import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join, normalize } from "node:path";
import { promisify } from "node:util";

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
  if (existsSync(join(dir, "main.nf")) && existsSync(join(dir, "meta.yml"))) found.add(dir);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.name.startsWith(".") && !SKIP_DIRS.has(entry.name)) {
      await walk(join(dir, entry.name), found);
    }
  }
}

export interface GitEvent {
  name: string;
  prBaseSha?: string;
  pushBeforeSha?: string;
}

/** Commit to diff against: an explicit ref, the PR base, or the previous push. Undefined means no base. */
export function baseCommit(since: string, event: GitEvent): string | undefined {
  if (since) return since;
  if (event.name.startsWith("pull_request")) return event.prBaseSha || undefined;
  if (event.name === "push" && event.pushBeforeSha && !/^0+$/.test(event.pushBeforeSha)) return event.pushBeforeSha;
  return undefined;
}

export async function changedFiles(base: string): Promise<string[]> {
  const known = await run("git", ["cat-file", "-e", `${base}^{commit}`]).then(
    () => true,
    () => false,
  );
  if (!known) {
    await run("git", ["fetch", "--quiet", "--no-tags", "--depth=1", "origin", base]).catch((error: Error) => {
      throw new Error(`Cannot fetch base commit ${base}: ${error.message}`);
    });
  }
  const { stdout } = await run("git", ["diff", "--name-only", base, "HEAD"], { maxBuffer: 64 * 1024 * 1024 });
  return stdout.split("\n").filter(Boolean);
}

/**
 * Modules that own at least one changed file. A file belongs to the deepest module that
 * contains it, so a change in samtools/sort does not also select a parent samtools module.
 */
export function filterChanged(modules: string[], files: string[]): string[] {
  const hit = new Set<string>();
  for (const file of files) {
    let owner: string | undefined;
    for (const dir of modules) {
      if ((dir === "." || file.startsWith(`${dir}/`)) && (!owner || dir.length > owner.length)) owner = dir;
    }
    if (owner) hit.add(owner);
  }
  return modules.filter((dir) => hit.has(dir));
}

/**
 * `0.0.0-<commit>` for the last commit on the first-parent history that touched a module
 * directory: the merge (or squash) commit that brought the change into the branch. A module
 * gets a new version only when a merge changes it. Needs full history.
 */
let shallow: Promise<boolean> | undefined;

export async function commitVersion(dir: string): Promise<string> {
  shallow ??= run("git", ["rev-parse", "--is-shallow-repository"]).then(({ stdout }) => stdout.trim() === "true");
  if (await shallow) throw new Error("version: commit needs the full git history. Check out with `fetch-depth: 0`.");
  const { stdout } = await run("git", ["log", "-1", "--first-parent", "--format=%H", "--", dir]);
  const sha = stdout.trim();
  if (!sha) throw new Error(`No commit touches ${dir}: commit it before publishing`);
  return `0.0.0-${sha.slice(0, 7)}`;
}
