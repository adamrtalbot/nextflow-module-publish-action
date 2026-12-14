import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { dirname, join, normalize, resolve } from "node:path";
import { promisify } from "node:util";
import { message } from "./registry.ts";

const run = promisify(execFile);
const SKIP_DIRS = new Set(["node_modules", "tests"]);

/**
 * Every module directory (one holding both main.nf and meta.yml) under each path, sorted.
 * Hidden directories, node_modules and tests are not searched.
 */
export async function discoverModules(paths: string[]): Promise<string[]> {
  const found = new Set<string>();
  for (const raw of paths) {
    const root = normalize(raw).replace(/\/+$/, "") || ".";
    if (!(await stat(root).catch(() => undefined))?.isDirectory()) throw new Error(`Path not found or not a directory: ${raw}`);
    const before = found.size;
    await walk(root, found);
    if (found.size === before) throw new Error(`No module (main.nf and meta.yml) found under ${raw}`);
  }
  return [...found].sort();
}

async function walk(dir: string, found: Set<string>): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = new Set(entries.filter((e) => e.isFile()).map((e) => e.name));
  if (files.has("main.nf") && files.has("meta.yml")) found.add(dir);
  await Promise.all(
    entries
      .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name))
      .map((e) => walk(join(dir, e.name), found)),
  );
}

export interface GitEvent {
  name: string;
  prBaseSha?: string;
  pushBeforeSha?: string;
}

/**
 * Commit to diff against: an explicit ref, the PR base, or the previous push. Throws when
 * there is none, rather than selecting every module and publishing them all.
 */
export function baseCommit(since: string, event: GitEvent): string {
  if (since) return since;
  if (event.name.startsWith("pull_request") && event.prBaseSha) return event.prBaseSha;
  if (event.name === "push" && event.pushBeforeSha && !/^0+$/.test(event.pushBeforeSha)) return event.pushBeforeSha;
  throw new Error(`changed-only found no base commit for event '${event.name}'. Set \`since\` to the commit SHA or branch name to diff against.`);
}

/** Absolute paths of the files changed between `base` and HEAD. */
export async function changedFiles(base: string): Promise<string[]> {
  let ref = base;
  const known = await run("git", ["cat-file", "-e", `${base}^{commit}`]).then(
    () => true,
    () => false,
  );
  if (!known) {
    await run("git", ["fetch", "--quiet", "--no-tags", "--depth=1", "origin", base]).catch((error: unknown) => {
      throw new Error(`Cannot fetch base commit ${base}: ${message(error)}`);
    });
    // fetching a branch by name creates no local ref, so diff against what was fetched
    ref = "FETCH_HEAD";
  }
  // git prints paths relative to the repository root, which need not be the working directory
  const [{ stdout: top }, { stdout }] = await Promise.all([
    run("git", ["rev-parse", "--show-toplevel"]),
    // -z prints paths raw: without it git quotes non-ASCII ones
    run("git", ["diff", "-z", "--name-only", ref, "HEAD"], { maxBuffer: 64 * 1024 * 1024 }),
  ]);
  return stdout
    .split("\0")
    .filter(Boolean)
    .map((file) => resolve(top.trim(), file));
}

/**
 * Modules that own at least one of the changed files (absolute paths). A file belongs to the
 * deepest module that contains it, so a change in samtools/sort does not also select a
 * parent samtools module. Module paths may be relative to the working directory or absolute.
 */
export function filterChanged(modules: string[], files: string[]): string[] {
  const known = new Set(modules.map((dir) => resolve(dir)));
  const hit = new Set<string>();
  for (const file of files) {
    // walk up from the file: the first module directory reached is the deepest owner
    for (let dir = dirname(file), up = ""; dir !== up; up = dir, dir = dirname(dir)) {
      if (known.has(dir)) {
        hit.add(dir);
        break;
      }
    }
  }
  return modules.filter((dir) => hit.has(resolve(dir)));
}
