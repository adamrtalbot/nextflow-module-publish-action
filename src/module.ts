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
}

export interface StagedModule {
  path: string;
  name: string;
  version: string;
  files: Files;
  errors: string[];
}

/**
 * Read a module, fill in missing meta.yml fields from `defaults` (in memory only, never in
 * the repository) and validate it. Errors are collected rather than thrown, so one run
 * reports every broken module.
 */
export async function stageModule(path: string, defaults: Defaults, validate: ValidateFunction): Promise<StagedModule> {
  const files = await readModuleFiles(path);
  const staged: StagedModule = { path, name: "", version: "", files, errors: [] };

  for (const file of REQUIRED_FILES) if (!files.has(file)) staged.errors.push(`Missing required file: ${file}`);
  const size = [...files.values()].reduce((total, data) => total + data.length, 0);
  if (size > MAX_SIZE) staged.errors.push(`Module size exceeds 1MB limit (${(size / MAX_SIZE).toFixed(2)}MB)`);

  const meta = files.get("meta.yml");
  if (!meta) return staged;
  const doc = parseDocument(meta.toString("utf8"));
  if (doc.errors.length) {
    staged.errors.push(...doc.errors.map((e) => `meta.yml: ${e.message}`));
    return staged;
  }

  let changed = false;
  const name = doc.get("name");
  if (defaults.namespace && typeof name === "string" && !name.includes("/")) {
    doc.set("name", `${defaults.namespace}/${name}`);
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
  staged.name = String((spec as { name?: unknown })?.name ?? "");
  staged.version = String((spec as { version?: unknown })?.version ?? "");
  if (!validate(spec)) {
    for (const e of validate.errors ?? []) staged.errors.push(`meta.yml${e.instancePath.replaceAll("/", ".")}: ${e.message}`);
  }
  return staged;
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
