import { describe, expect, it } from "vitest";
import { baseCommit, discoverModules, filterChanged } from "../../src/discover.ts";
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
