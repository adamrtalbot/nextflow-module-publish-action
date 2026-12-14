import { readFile } from "node:fs/promises";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parseDocument } from "yaml";
import { commitVersion } from "./discover.ts";
import { type Files, readModuleFiles } from "./bundle.ts";

export const DEFAULT_SCHEMA_URL = "https://raw.githubusercontent.com/nextflow-io/schemas/refs/heads/main/module/v1/schema.json";
const MAX_SIZE = 1024 * 1024;
const REQUIRED_FILES = ["main.nf", "meta.yml", "README.md"];

/** Values for meta.yml fields a module leaves out. `version: commit` derives one from git. */
export interface Defaults {
  namespace?: string;
  version?: string;
  license?: string;
  /** Write a README.md from meta.yml for modules that have none. */
  generateReadme?: boolean;
}

export interface StagedModule {
  path: string;
  name: string;
  version: string;
  files: Files;
  errors: string[];
  /** README.md was generated from meta.yml rather than read from the module. */
  generatedReadme?: boolean;
}

/**
 * Read a module, fill in missing meta.yml fields from `defaults` (in memory only, never in
 * the repository) and validate it. Errors are collected rather than thrown, so one run
 * reports every broken module.
 */
export async function stageModule(path: string, defaults: Defaults, validate: ValidateFunction): Promise<StagedModule> {
  const files = await readModuleFiles(path);
  const staged: StagedModule = { path, name: "", version: "", files, errors: [] };
  const checkFiles = () => {
    for (const file of REQUIRED_FILES) if (!files.has(file)) staged.errors.push(`Missing required file: ${file}`);
    const size = [...files.values()].reduce((total, data) => total + data.length, 0);
    if (size > MAX_SIZE) staged.errors.push(`Module size exceeds 1MB limit (${(size / MAX_SIZE).toFixed(2)}MB)`);
  };

  const meta = files.get("meta.yml");
  if (!meta) {
    checkFiles();
    return staged;
  }
  const doc = parseDocument(meta.toString("utf8"));
  if (doc.errors.length) {
    staged.errors.push(...doc.errors.map((e) => `meta.yml: ${e.message}`));
    return staged;
  }

  let changed = false;
  const name = doc.get("name");
  if (defaults.namespace && typeof name === "string" && !name.includes("/")) {
    doc.set("name", `${defaults.namespace}/${pathName(path, defaults.namespace) ?? name}`);
    changed = true;
  }
  if (defaults.version && !doc.has("version")) {
    try {
      doc.set("version", defaults.version === "commit" ? await commitVersion(path) : defaults.version);
      changed = true;
    } catch (error) {
      staged.errors.push((error as Error).message);
    }
  }
  if (defaults.license && !doc.has("license")) {
    doc.set("license", defaults.license);
    changed = true;
  }
  if (changed) files.set("meta.yml", Buffer.from(doc.toString()));

  const spec: unknown = doc.toJS();
  if (defaults.generateReadme && !files.has("README.md")) {
    files.set("README.md", Buffer.from(readme(spec)));
    staged.generatedReadme = true;
  }
  checkFiles();
  staged.name = String((spec as { name?: unknown })?.name ?? "");
  staged.version = String((spec as { version?: unknown })?.version ?? "");
  if (!validate(spec)) {
    for (const e of validate.errors ?? []) staged.errors.push(`meta.yml${e.instancePath.replaceAll("/", ".")}: ${e.message}`);
  }
  return staged;
}

/**
 * The module's path below a folder named after the namespace, the way the registry names
 * nf-core modules: modules/nf-core/bwa/mem gives bwa/mem, where meta.yml says bwa_mem.
 */
function pathName(path: string, namespace: string): string | undefined {
  const parts = path.split(/[\\/]/);
  const at = parts.lastIndexOf(namespace);
  return at >= 0 && at < parts.length - 1 ? parts.slice(at + 1).join("/") : undefined;
}

/** A short README.md from meta.yml: title, description, keywords, tools and license. */
export function readme(spec: unknown): string {
  const meta = (spec ?? {}) as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const lines = [`# ${text(meta.name) || "Module"}`, ""];
  if (text(meta.description)) lines.push(text(meta.description), "");
  const keywords = Array.isArray(meta.keywords) ? meta.keywords.map(text).filter(Boolean) : [];
  if (keywords.length) lines.push(`Keywords: ${keywords.join(", ")}`, "");

  // nf-core writes tools as a list of one-key maps: [{ fastqc: { description, homepage } }]
  const tools = (Array.isArray(meta.tools) ? meta.tools : []).flatMap((tool) =>
    tool && typeof tool === "object" ? Object.entries(tool as Record<string, Record<string, unknown> | null>) : [],
  );
  if (tools.length) {
    lines.push("## Tools", "");
    for (const [name, info] of tools) {
      const homepage = text(info?.homepage);
      const title = homepage ? `[${name}](${homepage})` : name;
      const description = text(info?.description).split("\n")[0];
      lines.push(`- ${title}${description ? `: ${description}` : ""}`);
    }
    lines.push("");
  }
  if (text(meta.license)) lines.push("## License", "", text(meta.license), "");
  return lines.join("\n");
}

/** Compile the meta.yml JSON schema from a URL or a local path. */
export async function loadSchema(location: string): Promise<ValidateFunction> {
  let text: string;
  if (/^https?:\/\//.test(location)) {
    const res = await fetch(location, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Cannot download module schema ${location}: HTTP ${res.status}`);
    text = await res.text();
  } else {
    text = await readFile(location.replace(/^file:\/\//, ""), "utf8");
  }
  let schema: object;
  try {
    schema = JSON.parse(text) as object;
  } catch (error) {
    throw new Error(`Module schema ${location} is not valid JSON: ${(error as Error).message}`);
  }
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats.default(ajv);
  return ajv.compile(schema);
}
