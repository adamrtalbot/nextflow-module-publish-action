import { type Document, isScalar, parseDocument } from "yaml";
import { type Files, readModuleFiles } from "./bundle.ts";

/** Values for meta.yml fields a module leaves out. */
export interface Defaults {
  namespace?: string;
  version?: string;
  license?: string;
  /** Write a README.md from meta.yml for modules that have none. */
  generateReadme?: boolean;
}

export interface StagedModule {
  name: string;
  version: string;
  files: Files;
  /** README.md was generated from meta.yml rather than read from the module. */
  generatedReadme?: boolean;
}

/**
 * Read a module as `nextflow module publish` would bundle it, filling in missing meta.yml
 * fields from `defaults` (in memory only, never in the repository). Validation is left to
 * the registry; this only needs the name and version to address the release.
 */
export async function stageModule(path: string, defaults: Defaults): Promise<StagedModule> {
  const files = await readModuleFiles(path);
  const meta = files.get("meta.yml");
  if (!meta) throw new Error("Missing meta.yml");
  const doc = parseDocument(meta.toString("utf8"));
  if (doc.errors.length) throw new Error(`Invalid meta.yml: ${doc.errors.map((e) => e.message).join("; ")}`);

  let changed = false;
  const name = scalarText(doc, "name");
  if (defaults.namespace && name && !name.includes("/")) {
    doc.set("name", `${defaults.namespace}/${pathName(path, defaults.namespace) ?? name}`);
    changed = true;
  }
  for (const key of ["version", "license"] as const) {
    // a key with no value (`version:`) counts as missing
    if (defaults[key] && !scalarText(doc, key)) {
      doc.set(key, defaults[key]);
      changed = true;
    }
  }
  if (changed) files.set("meta.yml", Buffer.from(doc.toString()));

  const spec = (doc.toJS() ?? {}) as Record<string, unknown>;
  const staged: StagedModule = { name: scalarText(doc, "name"), version: scalarText(doc, "version"), files };
  // the namespace input only prefixes an existing name, so it cannot stand in for a missing one
  if (!staged.name) throw new Error("meta.yml has no name");
  if (!staged.version) throw new Error("meta.yml has no version (set it in meta.yml or with the version input)");
  if (defaults.generateReadme && !files.has("README.md")) {
    files.set("README.md", Buffer.from(readme(spec)));
    staged.generatedReadme = true;
  }
  return staged;
}

/**
 * A top-level field as written in meta.yml. toJS() would read an unquoted `version: 1.10`
 * as the number 1.1, so non-string scalars use their source text. String values come first:
 * doc.set() updates a parsed scalar's value but leaves its source as it was.
 */
function scalarText(doc: Document, key: string): string {
  const node = doc.get(key, true);
  if (isScalar(node)) {
    if (typeof node.value === "string" || node.value == null) return node.value ?? "";
    return node.source ?? String(node.value);
  }
  return typeof node === "string" ? node : "";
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
function readme(meta: Record<string, unknown>): string {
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
