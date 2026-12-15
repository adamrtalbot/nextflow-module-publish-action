import { checksum, createBundle, readBundle, sameContent } from "./bundle.ts";
import { type Defaults, type StagedModule, stageModule } from "./module.ts";
import { message, type Registry, RegistryError, type Release } from "./registry.ts";

/**
 * - `new`: not in the registry; published unless this is a dry run
 * - `published`: published by this run
 * - `unchanged`: already in the registry with the same content, nothing to do
 * - `invalid`: meta.yml is missing, unreadable, or has no name or version, or another module
 *   in this run has the same name and version
 * - `conflict`: the registry has this version with different content, or revoked it
 * - `error`: the registry could not be checked
 * - `failed`: the registry rejected the upload; the message is the registry's
 */
export type Status = "new" | "published" | "unchanged" | "invalid" | "conflict" | "error" | "failed";

export interface Result {
  path: string;
  name: string;
  version: string;
  status: Status;
  checksum?: string;
  messages: string[];
}

export interface RunOptions {
  modules: string[];
  registry: Registry;
  defaults: Defaults;
  dryRun: boolean;
  concurrency?: number;
  log?: (line: string) => void;
}

export function isFailure(result: Result): boolean {
  return ["invalid", "conflict", "error", "failed"].includes(result.status);
}

/**
 * Publish each module as it is, skipping versions the registry already has with the same
 * content. Modules are independent: one failing does not stop the others, and the registry
 * does the validation, so its error is what gets reported. The exception is two modules that
 * resolve to the same name and version: neither is published, as which one wins is arbitrary.
 */
export async function run(options: RunOptions): Promise<Result[]> {
  const log = options.log ?? (() => {});
  const limit = options.concurrency ?? 8;
  const staged = await mapLimit(options.modules, limit, async (path) => {
    const result: Result = { path, name: "", version: "", status: "invalid", messages: [] };
    try {
      const module = await stageModule(path, options.defaults);
      Object.assign(result, { name: module.name, version: module.version });
      const bundle = createBundle(module.files);
      result.checksum = checksum(bundle);
      return { result, module, bundle };
    } catch (error) {
      result.messages.push(message(error));
      return { result };
    }
  });

  const paths = new Map<string, string[]>();
  for (const { result, module } of staged) {
    if (!module) continue;
    const ref = `${result.name}@${result.version}`;
    paths.set(ref, [...(paths.get(ref) ?? []), result.path]);
  }

  return mapLimit(staged, limit, async ({ result, module, bundle }) => {
    if (!module || !bundle) return result;
    const ref = `${module.name}@${module.version}`;
    const others = paths.get(ref)!.filter((p) => p !== result.path);
    if (others.length) {
      result.messages.push(`${ref} is also defined by ${others.join(", ")}. Give each module its own name or version.`);
      return result;
    }
    result.status = await check(options.registry, module, result);
    if (result.status === "new" && !options.dryRun) {
      result.status = await publish(options.registry, module, bundle, result);
      if (result.status === "published") log(`Published ${ref}`);
    }
    return result;
  });
}

/** Compare with the registry. Never throws: a failed lookup is an `error`, never `new`. */
async function check(registry: Registry, staged: StagedModule, result: Result): Promise<Status> {
  const ref = `${staged.name}@${staged.version}`;
  try {
    const existing = await registry.getRelease(staged.name, staged.version);
    if (!existing) return "new";
    if (existing.status === "REVOKED") {
      result.messages.push(`${ref} was revoked. Bump the version in meta.yml.`);
      return "conflict";
    }
    if (await sameAsPublished(registry, staged, existing, result.checksum!)) return "unchanged";
    result.messages.push(`${ref} is already published with different content (registry ${existing.checksum}). Bump the version in meta.yml.`);
    return "conflict";
  } catch (error) {
    result.messages.push(message(error));
    return "error";
  }
}

async function publish(registry: Registry, staged: StagedModule, bundle: Buffer, result: Result): Promise<Status> {
  try {
    const release = await registry.publish(staged.name, staged.version, bundle);
    if (release.checksum !== result.checksum) {
      result.messages.push(`Registry stored checksum ${release.checksum}, expected ${result.checksum}`);
    }
    return "published";
  } catch (error) {
    // 409: another run published this version since the check, so check again
    if (error instanceof RegistryError && error.status === 409) {
      const status = await check(registry, staged, result);
      if (status !== "new") return status;
    }
    result.messages.push(message(error));
    return "failed";
  }
}

/**
 * Same checksum, or same files when the existing bundle was built differently (e.g. by the
 * CLI). A generated README.md adds nothing meta.yml does not say, so it is ignored when the
 * published bundle has none, as with modules the registry imported from git.
 */
async function sameAsPublished(registry: Registry, staged: StagedModule, existing: Release, local: string): Promise<boolean> {
  if (existing.checksum === local) return true;
  const remote = readBundle(await registry.download(staged.name, existing.version, existing.checksum));
  const files = new Map(staged.files);
  if (staged.generatedReadme && !remote.has("README.md")) files.delete("README.md");
  return sameContent(files, remote);
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
