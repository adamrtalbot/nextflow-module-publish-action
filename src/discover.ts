import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join, normalize, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { parse } from "yaml";
import type { components } from "./api/schema.d.ts";
import { message } from "./registry.ts";

type ModuleKind = components["schemas"]["ModuleKind"];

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
    // count each root on its own, so a path nested in an earlier one is not reported empty
    const own = new Set<string>();
    await walk(root, own);
    if (!own.size) throw new Error(`No module (main.nf and meta.yml) found under ${raw}`);
    for (const dir of own) found.add(dir);
  }
  return [...found].sort();
}

async function walk(dir: string, found: Set<string>): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = new Set(entries.filter((e) => e.isFile()).map((e) => e.name));
  const isModule = files.has("main.nf") && files.has("meta.yml");
  if (isModule) found.add(dir);
  await Promise.all(
    entries
      // a module's own modules/ holds its installed dependencies, which its bundle leaves out too
      .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name) && !(isModule && e.name === "modules"))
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

const succeeds = (args: string[]) =>
  run("git", args).then(
    () => true,
    () => false,
  );

/**
 * Absolute paths of the files changed between `base` and HEAD. With `fromMergeBase` (a
 * `since` ref, which may have moved on since HEAD branched off it) the diff starts at their
 * merge base, so changes made only on `base` are not selected. A shallow clone is unshallowed
 * to find it. The PR base and the previous push need no merge base: HEAD descends from them.
 */
export async function changedFiles(base: string, fromMergeBase = false): Promise<string[]> {
  let ref = base;
  const fetch = async (...args: string[]) => {
    await run("git", ["fetch", "--quiet", "--no-tags", ...args, "origin", base]).catch((error: unknown) => {
      throw new Error(`Cannot fetch base commit ${base}: ${message(error)}`);
    });
    // fetching a branch by name creates no local ref, so diff against what was fetched
    ref = "FETCH_HEAD";
  };
  if (!(await succeeds(["cat-file", "-e", `${base}^{commit}`]))) await fetch("--depth=1");
  if (fromMergeBase && !(await succeeds(["merge-base", ref, "HEAD"]))) {
    const { stdout: shallow } = await run("git", ["rev-parse", "--is-shallow-repository"]);
    if (shallow.trim() === "true") await fetch("--unshallow");
    // without a merge base a two-dot diff would select modules changed only on `base`: fail instead
    if (!(await succeeds(["merge-base", ref, "HEAD"]))) throw new Error(`No common history between ${base} and HEAD`);
  }
  // git prints paths relative to the repository root, which need not be the working directory
  const [{ stdout: top }, { stdout }] = await Promise.all([
    run("git", ["rev-parse", "--show-toplevel"]),
    // -z prints paths raw: without it git quotes non-ASCII ones; --no-renames lists both sides of a move; A...B diffs from their merge base
    run("git", ["diff", "-z", "--name-only", "--no-renames", fromMergeBase ? `${ref}...HEAD` : `${ref}..HEAD`], { maxBuffer: 64 * 1024 * 1024 }),
  ]);
  return stdout
    .split("\0")
    .filter(Boolean)
    .map((file) => resolve(top.trim(), file));
}

const KINDS: readonly ModuleKind[] = ["Process", "Workflow"];

/**
 * Modules whose meta.yml declares `kind`, which must be one of the registry's kinds (exact
 * case, as the registry matches). Like the registry, a module with no kind counts as a
 * Process. A meta.yml that can't be read, or declares a kind the registry rejects, is kept,
 * so the run reports it rather than skipping it.
 */
export async function filterKind(modules: string[], kind: string): Promise<string[]> {
  if (!KINDS.includes(kind as ModuleKind)) throw new Error(`kind must be ${KINDS.join(" or ")}, not '${kind}'`);
  const keep = await Promise.all(
    modules.map(async (dir) => {
      try {
        const declared: unknown = parse(await readFile(join(dir, "meta.yml"), "utf8"))?.kind ?? "Process";
        // a kind the registry rejects is kept, so the run reports the registry's error
        return declared === kind || !KINDS.includes(declared as ModuleKind);
      } catch {
        return true;
      }
    }),
  );
  return modules.filter((_, i) => keep[i]);
}

/**
 * Modules whose bundle holds at least one of the changed files (absolute paths). A bundle
 * holds nested modules too, so a change in samtools/sort also selects a parent samtools
 * module, but not one whose own modules/, `.git` or `.module-info` holds the file, as the
 * bundle leaves those out. Module paths may be relative to the working directory or absolute.
 */
export function filterChanged(modules: string[], files: string[]): string[] {
  const known = new Set(modules.map((dir) => resolve(dir)));
  const hit = new Set<string>();
  for (const file of files) {
    for (let dir = dirname(file), up = ""; dir !== up; up = dir, dir = dirname(dir)) {
      if (!known.has(dir)) continue;
      // same exclusions as readModuleFiles
      const parts = relative(dir, file).split(sep);
      if (parts[0] !== "modules" && !parts.some((p) => p === ".git" || p === ".module-info")) hit.add(dir);
    }
  }
  return modules.filter((dir) => hit.has(resolve(dir)));
}
