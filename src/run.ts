import type { ValidateFunction } from "ajv";
import { checksum, createBundle, readBundle, sameContent } from "./bundle.ts";
import { type Defaults, type StagedModule, stageModule } from "./module.ts";
import { Registry, RegistryError, type Release } from "./registry.ts";

/**
 * - `new`: not in the registry; published unless this is a dry run
 * - `published`: published by this run
 * - `unchanged`: already in the registry with the same content, nothing to do
 * - `invalid`: failed validation
 * - `conflict`: the registry has this version with different content
 * - `error`: the registry could not be checked
 * - `failed`: publishing failed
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
  validate: ValidateFunction;
  defaults: Defaults;
  dryRun: boolean;
  concurrency?: number;
  log?: (line: string) => void;
}

const BAD: Status[] = ["invalid", "conflict", "error", "failed"];

export function isFailure(result: Result): boolean {
  return BAD.includes(result.status);
}

/**
 * Validate every module and compare it with the registry, then publish the new ones.
 * Nothing is published if any module is invalid, conflicts or cannot be checked: a
 * published version cannot be replaced, so a partial run is worse than none.
 */
export async function run(options: RunOptions): Promise<Result[]> {
  const { registry, log = () => {} } = options;
  const bundles = new Map<string, Buffer>();
  const stagedByPath = new Map<string, StagedModule>();

  const results = await mapLimit(options.modules, options.concurrency ?? 8, async (path): Promise<Result> => {
    const staged = await stageModule(path, options.defaults, options.validate).catch((error: Error) => ({
      path,
      name: "",
      version: "",
      files: new Map(),
      errors: [error.message],
    }));
    const result: Result = { path, name: staged.name, version: staged.version, status: "invalid", messages: staged.errors };
    if (staged.errors.length) return result;

    const bundle = createBundle(staged.files);
    result.checksum = checksum(bundle);
    try {
      const existing = await registry.getRelease(staged.name, staged.version);
      if (!existing) {
        result.status = "new";
      } else if (existing.status === "REVOKED") {
        result.status = "conflict";
        result.messages.push(`${staged.name}@${staged.version} was revoked. Bump the version in meta.yml.`);
      } else {
        result.status = await compare(registry, staged, existing, result.checksum);
      }
      if (result.status === "conflict" && existing?.status !== "REVOKED") {
        result.messages.push(
          `${staged.name}@${staged.version} is already published with different content (registry ${existing!.checksum}). Bump the version in meta.yml.`,
        );
      }
    } catch (error) {
      result.status = "error";
      result.messages.push((error as Error).message);
    }
    if (result.status === "new") {
      bundles.set(path, bundle);
      stagedByPath.set(path, staged as StagedModule);
    }
    return result;
  });

  const seen = new Map<string, string>();
  for (const result of results.filter((r) => r.name)) {
    const ref = `${result.name}@${result.version}`;
    const first = seen.get(ref);
    if (first) {
      result.status = "invalid";
      result.messages.push(`${ref} is also defined by ${first}`);
    } else seen.set(ref, result.path);
  }

  const ready = results.filter((r) => r.status === "new");
  if (results.some(isFailure)) {
    if (ready.length) log(`Not publishing ${ready.length} new module(s): fix the failures above first.`);
    return results;
  }
  if (options.dryRun) return results;

  // Publish one at a time and carry on past failures, so every module is reported.
  for (const result of ready) {
    try {
      const release = await registry.publish(result.name, result.version, bundles.get(result.path)!);
      result.status = "published";
      if (release.checksum !== result.checksum) {
        result.messages.push(`Registry stored checksum ${release.checksum}, expected ${result.checksum}`);
      }
      log(`Published ${result.name}@${result.version}`);
    } catch (error) {
      // 409: another run published this version since the check, so compare again
      const existing = error instanceof RegistryError && error.status === 409
        ? await registry.getRelease(result.name, result.version).catch(() => undefined)
        : undefined;
      const staged = existing && stagedByPath.get(result.path);
      if (staged && (await compare(registry, staged, existing, result.checksum!).catch(() => "conflict")) === "unchanged") {
        result.status = "unchanged";
      } else {
        result.status = "failed";
        result.messages.push((error as Error).message);
      }
    }
  }
  return results;
}

/**
 * Same checksum, or same files when the existing bundle was built differently (e.g. by the
 * CLI). A generated README.md adds nothing meta.yml does not say, so it is ignored when the
 * published bundle has none, as with modules the registry imported from git.
 */
async function compare(registry: Registry, staged: StagedModule, existing: Release, local: string): Promise<Status> {
  if (existing.checksum === local) return "unchanged";
  const remote = readBundle(await registry.download(staged.name, existing.version, existing.checksum));
  const files = new Map(staged.files);
  if (staged.generatedReadme && !remote.has("README.md")) files.delete("README.md");
  return sameContent(files, remote) ? "unchanged" : "conflict";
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
