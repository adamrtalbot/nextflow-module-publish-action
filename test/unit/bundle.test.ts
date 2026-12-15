import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checksum, createBundle, Files, readBundle, readModuleFiles, sameContent } from "../../src/bundle.ts";
import { moduleFiles, tempDir, writeFiles } from "./helpers.ts";

describe("bundle", () => {
  it("is byte-identical for the same files whatever their mtimes", async () => {
    const a = tempDir();
    const b = tempDir();
    writeFiles(a, moduleFiles("acme/hello"));
    writeFiles(b, moduleFiles("acme/hello"));
    utimesSync(join(b, "main.nf"), 0, 0);
    const bundleA = createBundle(await readModuleFiles(a));
    expect(checksum(bundleA)).toBe(checksum(createBundle(await readModuleFiles(b))));
    expect(checksum(bundleA)).toMatch(/^sha256:[a-f0-9]{64}$/);
  });

  it("round-trips files, including long paths", async () => {
    const dir = tempDir();
    const long = `${"d".repeat(60)}/${"e".repeat(60)}/file.txt`;
    writeFiles(dir, moduleFiles("acme/hello", { [long]: "deep", "resources/usr/bin/x.py": "print(1)" }));
    const files = await readModuleFiles(dir);
    expect(readBundle(createBundle(files))).toEqual(files);
  });

  it("extracts with the system tar", async () => {
    const dir = tempDir();
    const long = `${"d".repeat(60)}/${"e".repeat(60)}/file.txt`;
    writeFiles(dir, moduleFiles("acme/hello", { [long]: "deep", "resources/usr/bin/x.py": "print(1)" }));
    const out = tempDir();
    writeFileSync(join(out, "b.tgz"), createBundle(await readModuleFiles(dir)));
    mkdirSync(join(out, "x"));
    execFileSync("tar", ["xzf", join(out, "b.tgz"), "-C", join(out, "x")]);
    expect(sameContent(await readModuleFiles(join(out, "x")), await readModuleFiles(dir))).toBe(true);
  });

  it("leaves out .module-info and the vendored modules/ directory", async () => {
    const dir = tempDir();
    writeFiles(dir, moduleFiles("acme/hello", { ".module-info": "x", "modules/dep/main.nf": "x", "tests/main.nf.test": "x" }));
    expect([...(await readModuleFiles(dir)).keys()].sort()).toEqual(["README.md", "main.nf", "meta.yml", "tests/main.nf.test"]);
  });

  it("leaves out .git at any depth but keeps other hidden files", async () => {
    const dir = tempDir();
    writeFiles(dir, moduleFiles("acme/hello", { ".git/HEAD": "x", "sub/.git": "x", ".github/ci.yml": "x" }));
    expect([...(await readModuleFiles(dir)).keys()].sort()).toEqual([".github/ci.yml", "README.md", "main.nf", "meta.yml"]);
  });

  it("splits long non-ASCII paths by bytes, and rejects ones that don't fit", () => {
    const bundle = (path: string) => createBundle(new Files([[path, Buffer.from("x")]]));
    const fits = `${"é".repeat(70)}/${"é".repeat(40)}/x.txt`; // last "/" leaves a 221-byte prefix
    expect([...readBundle(bundle(fits)).keys()]).toEqual([fits]);
    expect(() => bundle(`${"é".repeat(100)}/${"x".repeat(20)}`)).toThrow("Path too long");
  });

  it("names the file when a symlinked directory cannot be read", async () => {
    const dir = tempDir();
    writeFiles(dir, moduleFiles("acme/hello", { "real/x.txt": "x" }));
    symlinkSync("real", join(dir, "link"));
    await expect(readModuleFiles(dir)).rejects.toThrow("Cannot read link: EISDIR");
  });

  it("keeps the executable bit of files executable on disk", async () => {
    const dir = tempDir();
    writeFiles(dir, moduleFiles("acme/hello", { "resources/usr/bin/tool.sh": "echo hi" }));
    chmodSync(join(dir, "resources/usr/bin/tool.sh"), 0o755);
    const out = tempDir();
    writeFileSync(join(out, "b.tgz"), createBundle(await readModuleFiles(dir)));
    const listing = execFileSync("tar", ["tvzf", join(out, "b.tgz")]).toString();
    expect(listing).toMatch(/^-rwxr-xr-x .*resources\/usr\/bin\/tool\.sh$/m);
    expect(listing).toMatch(/^-rw-r--r-- .*main\.nf$/m);
  });

  it("reads bundles made by the system tar, which carry owners, mtimes and directory entries", async () => {
    const dir = tempDir();
    writeFiles(dir, moduleFiles("acme/hello", { "resources/usr/bin/x.py": "print(1)" }));
    const out = join(tempDir(), "b.tgz");
    execFileSync("tar", ["czf", out, "-C", dir, "."], { env: { ...process.env, COPYFILE_DISABLE: "1" } }); // no macOS ._ files
    expect(sameContent(readBundle(readFileSync(out)), await readModuleFiles(dir))).toBe(true);
  });
});

describe("sameContent", () => {
  const files = (meta: string, main = "x") => new Map([["meta.yml", Buffer.from(meta)], ["main.nf", Buffer.from(main)]]);

  it("compares meta.yml as YAML, since the registry rewrites it on import", () => {
    expect(sameContent(files("name: a/b\nkeywords:\n  - qc\n"), files('---\nname: "a/b"\nkeywords:\n- "qc"\n'))).toBe(true);
    expect(sameContent(files("name: a/b\n"), files("name: a/c\n"))).toBe(false);
  });

  it("compares other files byte for byte, and the file set", () => {
    expect(sameContent(files("name: a/b", "x"), files("name: a/b", "y"))).toBe(false);
    const more = files("name: a/b");
    more.set("extra", Buffer.from(""));
    expect(sameContent(files("name: a/b"), more)).toBe(false);
  });
});
