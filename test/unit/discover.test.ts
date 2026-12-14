import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { baseCommit, changedFiles, discoverModules, filterChanged, filterKind } from "../../src/discover.ts";
import { moduleFiles, tempDir, writeFiles } from "./helpers.ts";

describe("discoverModules", () => {
  it("finds nested modules and skips tests and hidden directories", async () => {
    const root = tempDir();
    for (const m of ["a", "tool", "tool/sub"]) writeFiles(`${root}/modules/${m}`, moduleFiles(`acme/${m}`));
    writeFiles(`${root}/modules/a/tests`, moduleFiles("acme/not-a-module"));
    writeFiles(`${root}/.hidden/x`, moduleFiles("acme/hidden"));
    const found = await discoverModules([`${root}/modules/`]);
    expect(found.map((d) => d.slice(root.length + 1))).toEqual(["modules/a", "modules/tool", "modules/tool/sub"]);
  });

  it("skips the dependencies a module installs under its own modules/", async () => {
    const root = tempDir();
    writeFiles(`${root}/wf`, moduleFiles("acme/wf"));
    writeFiles(`${root}/wf/modules/nf-core/fastqc`, moduleFiles("nf-core/fastqc"));
    writeFiles(`${root}/repo/modules/hello`, moduleFiles("acme/hello"));
    const found = await discoverModules([root]);
    expect(found.map((d) => d.slice(root.length + 1))).toEqual(["repo/modules/hello", "wf"]);
  });

  it("accepts a path nested in an earlier one, listing each module once", async () => {
    const root = tempDir();
    for (const m of ["a", "a/sub"]) writeFiles(`${root}/${m}`, moduleFiles(`acme/${m}`));
    const found = await discoverModules([`${root}/a`, `${root}/a/sub`]);
    expect(found.map((d) => d.slice(root.length + 1))).toEqual(["a", "a/sub"]);
  });

  it("fails on a missing path or a path with no module", async () => {
    await expect(discoverModules(["/does/not/exist"])).rejects.toThrow("Path not found");
    await expect(discoverModules([tempDir()])).rejects.toThrow("No module");
  });
});

describe("filterKind", () => {
  it("keeps modules whose meta.yml declares a wanted kind, a missing kind counting as Process", async () => {
    const root = tempDir();
    writeFiles(root, {
      "proc/meta.yml": "name: acme/proc\n",
      "flow/meta.yml": "name: acme/flow\nkind: Workflow\n",
      "lower/meta.yml": "name: acme/lower\nkind: workflow\n",
      "broken/meta.yml": "name: [\n",
    });
    const dirs = ["proc", "flow", "lower", "broken"].map((d) => join(root, d));
    const names = async (kind: string) => (await filterKind(dirs, kind)).map((d) => d.slice(root.length + 1));
    expect(await names("Process")).toEqual(["proc", "lower", "broken"]);
    expect(await names("Workflow")).toEqual(["flow", "lower", "broken"]);
    // the registry matches kind case-sensitively, so a typo or other case is an error
    await expect(names("workflow")).rejects.toThrow("kind must be Process or Workflow, not 'workflow'");
    await expect(names("Process,Workflow")).rejects.toThrow("kind must be Process or Workflow");
  });
});

describe("filterChanged", () => {
  const modules = ["modules/a", "modules/tool", "modules/tool/sub"];
  const abs = (...files: string[]) => files.map((f) => resolve(f));
  it("selects every module whose bundle holds the file", () => {
    // modules/tool bundles modules/tool/sub, so a change there changes both bundles
    expect(filterChanged(modules, abs("modules/tool/sub/main.nf"))).toEqual(["modules/tool", "modules/tool/sub"]);
    expect(filterChanged(modules, abs("modules/tool/main.nf", "README.md", "modules/ab/x"))).toEqual(["modules/tool"]);
  });
  it("skips files the bundle leaves out", () => {
    const files = abs("modules/tool/modules/dep/main.nf", "modules/tool/.module-info", "modules/tool/sub/.git/HEAD");
    expect(filterChanged(modules, files)).toEqual([]);
    // a nested modules/ below the root is bundled
    expect(filterChanged(modules, abs("modules/a/x/modules/y"))).toEqual(["modules/a"]);
  });
});

describe("changedFiles", () => {
  it("matches modules when the working directory is not the repository root", async () => {
    const root = realpathSync(tempDir());
    writeFiles(join(root, "pkg/modules/a"), moduleFiles("acme/a"));
    writeFiles(join(root, "pkg/modules/b"), moduleFiles("acme/b"));
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "one");
    writeFiles(join(root, "pkg/modules/b"), { "main.nf": "changed" });
    git("commit", "-qam", "two");
    const cwd = process.cwd();
    process.chdir(join(root, "pkg"));
    try {
      const files = await changedFiles("HEAD~1");
      expect(filterChanged(["modules/a", "modules/b"], files)).toEqual(["modules/b"]);
      expect(filterChanged([join(root, "pkg/modules/b")], files)).toEqual([join(root, "pkg/modules/b")]);
    } finally {
      process.chdir(cwd);
    }
  });

  it("matches modules whose paths have non-ASCII characters", async () => {
    const root = realpathSync(tempDir());
    writeFiles(join(root, "modules/café"), moduleFiles("acme/cafe"));
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "one");
    writeFiles(join(root, "modules/café"), { "main.nf": "changed" });
    git("commit", "-qam", "two");
    const cwd = process.cwd();
    process.chdir(root);
    try {
      expect(filterChanged(["modules/café"], await changedFiles("HEAD~1"))).toEqual(["modules/café"]);
    } finally {
      process.chdir(cwd);
    }
  });

  it("selects the module a file was moved out of", async () => {
    const root = realpathSync(tempDir());
    writeFiles(join(root, "modules/a"), { ...moduleFiles("acme/a"), "data.txt": "same content" });
    writeFiles(join(root, "modules/b"), moduleFiles("acme/b"));
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "one");
    git("mv", "modules/a/data.txt", "modules/b/data.txt");
    git("commit", "-qm", "two");
    const cwd = process.cwd();
    process.chdir(root);
    try {
      expect(filterChanged(["modules/a", "modules/b"], await changedFiles("HEAD~1"))).toEqual(["modules/a", "modules/b"]);
    } finally {
      process.chdir(cwd);
    }
  });

  it("diffs against a branch name missing from a shallow clone", async () => {
    const origin = realpathSync(tempDir());
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" });
    writeFiles(join(origin, "modules/a"), moduleFiles("acme/a"));
    writeFiles(join(origin, "modules/b"), moduleFiles("acme/b"));
    git(origin, "init", "-q", "-b", "main");
    git(origin, "add", "-A");
    git(origin, "commit", "-qm", "one");
    git(origin, "checkout", "-qb", "feature");
    writeFiles(join(origin, "modules/b"), { "main.nf": "changed" });
    git(origin, "commit", "-qam", "two");
    const clone = realpathSync(tempDir());
    git(clone, "clone", "-q", "--depth=1", "--single-branch", "--branch", "feature", `file://${origin}`, ".");
    const cwd = process.cwd();
    process.chdir(clone);
    try {
      expect(filterChanged(["modules/a", "modules/b"], await changedFiles("main"))).toEqual(["modules/b"]);
    } finally {
      process.chdir(cwd);
    }
  });

  it("ignores changes made only on a since branch that moved on, in a shallow clone", async () => {
    const origin = realpathSync(tempDir());
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" });
    writeFiles(join(origin, "modules/x"), moduleFiles("acme/x"));
    writeFiles(join(origin, "modules/y"), moduleFiles("acme/y"));
    git(origin, "init", "-q", "-b", "main");
    git(origin, "add", "-A");
    git(origin, "commit", "-qm", "one");
    git(origin, "checkout", "-qb", "feat");
    writeFiles(join(origin, "modules/y"), { "main.nf": "changed on feat" });
    git(origin, "commit", "-qam", "feat");
    git(origin, "checkout", "-q", "main");
    writeFiles(join(origin, "modules/x"), { "main.nf": "changed on main" });
    git(origin, "commit", "-qam", "main");
    const clone = realpathSync(tempDir());
    git(clone, "clone", "-q", "--depth=1", "--single-branch", "--branch", "feat", `file://${origin}`, ".");
    const cwd = process.cwd();
    process.chdir(clone);
    try {
      expect(filterChanged(["modules/x", "modules/y"], await changedFiles("main", true))).toEqual(["modules/y"]);
    } finally {
      process.chdir(cwd);
    }
  });

  it("fails when a since ref shares no history with HEAD", async () => {
    const root = realpathSync(tempDir());
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root, stdio: "pipe" });
    writeFiles(join(root, "modules/x"), moduleFiles("acme/x"));
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-qm", "one");
    git("checkout", "-q", "--orphan", "other");
    git("commit", "-qm", "unrelated");
    const cwd = process.cwd();
    process.chdir(root);
    try {
      await expect(changedFiles("main", true)).rejects.toThrow("No common history");
    } finally {
      process.chdir(cwd);
    }
  });
});

describe("baseCommit", () => {
  it("prefers since, then the PR base, then the previous push", () => {
    expect(baseCommit("abc", { name: "push", pushBeforeSha: "def" })).toBe("abc");
    expect(baseCommit("", { name: "pull_request_target", prBaseSha: "pr" })).toBe("pr");
    expect(baseCommit("", { name: "push", pushBeforeSha: "def" })).toBe("def");
  });
  it("fails rather than selecting every module when there is no base", () => {
    expect(() => baseCommit("", { name: "push", pushBeforeSha: "0000000" })).toThrow("Set `since`");
    expect(() => baseCommit("", { name: "pull_request" })).toThrow("Set `since`");
    expect(() => baseCommit("", { name: "workflow_dispatch" })).toThrow("event 'workflow_dispatch'");
  });
});
