import { describe, expect, it } from "vitest";
import { baseCommit, commitVersion, discoverModules, filterChanged } from "../../src/discover.ts";
import { git, moduleFiles, tempDir, writeFiles } from "./helpers.ts";

describe("discoverModules", () => {
  it("finds nested modules and skips tests and hidden directories", async () => {
    const root = tempDir();
    for (const m of ["a", "tool", "tool/sub"]) writeFiles(`${root}/modules/${m}`, moduleFiles(`acme/${m}`));
    writeFiles(`${root}/modules/a/tests`, moduleFiles("acme/not-a-module"));
    writeFiles(`${root}/.hidden/x`, moduleFiles("acme/hidden"));
    const found = await discoverModules([`${root}/modules/`]);
    expect(found.map((d) => d.slice(root.length + 1))).toEqual(["modules/a", "modules/tool", "modules/tool/sub"]);
  });

  it("fails on a missing path or a path with no module", async () => {
    await expect(discoverModules(["/does/not/exist"])).rejects.toThrow("Path not found");
    await expect(discoverModules([tempDir()])).rejects.toThrow("No module");
  });
});

describe("filterChanged", () => {
  const modules = ["modules/a", "modules/tool", "modules/tool/sub"];
  it("gives a file to the deepest module containing it", () => {
    expect(filterChanged(modules, ["modules/tool/sub/main.nf"])).toEqual(["modules/tool/sub"]);
    expect(filterChanged(modules, ["modules/tool/main.nf", "README.md", "modules/ab/x"])).toEqual(["modules/tool"]);
  });
});

describe("baseCommit", () => {
  it("prefers since, then the PR base, then the previous push", () => {
    expect(baseCommit("abc", { name: "push", pushBeforeSha: "def" })).toBe("abc");
    expect(baseCommit("", { name: "pull_request_target", prBaseSha: "pr" })).toBe("pr");
    expect(baseCommit("", { name: "push", pushBeforeSha: "def" })).toBe("def");
    expect(baseCommit("", { name: "push", pushBeforeSha: "0000000" })).toBeUndefined();
    expect(baseCommit("", { name: "workflow_dispatch" })).toBeUndefined();
  });
});

describe("commitVersion", () => {
  it("uses the last commit touching the module", async () => {
    const root = tempDir();
    writeFiles(`${root}/a`, moduleFiles("acme/a"));
    writeFiles(`${root}/b`, moduleFiles("acme/b"));
    git(root, "init", "-q");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "one");
    const first = git(root, "rev-parse", "HEAD").trim();
    writeFiles(`${root}/b`, { "main.nf": "changed" });
    git(root, "commit", "-qam", "two");
    // a branch merged with a merge commit: the version is the merge, not the branch commit
    git(root, "switch", "-qc", "feature");
    writeFiles(`${root}/a`, { "main.nf": "feature" });
    git(root, "commit", "-qam", "feature");
    git(root, "switch", "-q", "-");
    git(root, "merge", "-q", "--no-ff", "-m", "merge", "feature");
    const merge = git(root, "rev-parse", "HEAD").trim();
    const cwd = process.cwd();
    process.chdir(root);
    try {
      expect(await commitVersion("a")).toBe(`0.0.0-${merge.slice(0, 7)}`);
      expect(await commitVersion("b")).not.toBe(`0.0.0-${first.slice(0, 7)}`);
    } finally {
      process.chdir(cwd);
    }
  });
});
