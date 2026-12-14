import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checksum, createBundle, readBundle, readModuleFiles } from "../../src/bundle.ts";
import { Registry } from "../../src/registry.ts";
import { run, type RunOptions } from "../../src/run.ts";
import { fakeRegistry, moduleFiles, tempDir, writeFiles } from "./helpers.ts";

let registry: Awaited<ReturnType<typeof fakeRegistry>>;
afterEach(() => registry?.close());

function repo(modules: Record<string, Record<string, string>>): string[] {
  const root = tempDir();
  for (const [dir, files] of Object.entries(modules)) writeFiles(join(root, dir), files);
  return Object.keys(modules).map((dir) => join(root, dir));
}

function options(modules: string[], extra: Partial<RunOptions> = {}): RunOptions {
  return {
    modules,
    registry: new Registry({ url: registry.url, token: "secret", attempts: 1 }),
    defaults: {},
    dryRun: false,
    ...extra,
  };
}

const posts = () => registry.calls.filter((c) => c.method === "POST");

describe("run", () => {
  it("publishes new modules with a bearer token and a base64 bundle", async () => {
    registry = await fakeRegistry();
    const [dir] = repo({ hello: moduleFiles("acme/hello") });
    const [result] = await run(options([dir!]));
    expect(result).toMatchObject({ name: "acme/hello", version: "1.0.0", status: "published" });
    expect(posts()).toHaveLength(1);
    expect(posts()[0]).toMatchObject({ url: "/api/v1/modules/acme%2Fhello", authorization: "Bearer secret", body: { version: "1.0.0" } });
    expect(checksum(Buffer.from(posts()[0]!.body!.bundle, "base64"))).toBe(result!.checksum);
  });

  it("publishes a module without a README.md", async () => {
    registry = await fakeRegistry();
    const [dir] = repo({ hello: { "main.nf": "x", "meta.yml": "name: acme/hello\nversion: 1.0.0\n" } });
    expect((await run(options([dir!])))[0]!.status).toBe("published");
  });

  it("marks a module whose bundle cannot be built invalid, and still checks the others", async () => {
    registry = await fakeRegistry();
    const [long, ok] = repo({ long: moduleFiles("acme/long", { [`${"x".repeat(120)}.txt`]: "x" }), ok: moduleFiles("acme/ok") });
    const results = await run(options([long!, ok!], { dryRun: true }));
    expect(results[0]).toMatchObject({ name: "acme/long", status: "invalid", messages: [expect.stringContaining("Path too long")] });
    expect(results[1]!.status).toBe("new");
  });

  it("checks the registry but publishes nothing in a dry run", async () => {
    registry = await fakeRegistry();
    const [dir] = repo({ hello: moduleFiles("acme/hello") });
    expect((await run(options([dir!], { dryRun: true })))[0]!.status).toBe("new");
    expect(posts()).toHaveLength(0);
  });

  it("skips a version already published with the same bundle", async () => {
    const [dir] = repo({ hello: moduleFiles("acme/hello") });
    const bundle = createBundle(await readModuleFiles(dir!));
    registry = await fakeRegistry({ releases: { "acme/hello@1.0.0": { version: "1.0.0", bundle, checksum: checksum(bundle) } } });
    expect((await run(options([dir!])))[0]!.status).toBe("unchanged");
    expect(posts()).toHaveLength(0);
  });

  it("skips a version published with the same content in a differently built bundle", async () => {
    const [dir] = repo({ hello: moduleFiles("acme/hello") });
    const out = join(tempDir(), "cli.tgz");
    execFileSync("tar", ["czf", out, "-C", dir!, "."], { env: { ...process.env, COPYFILE_DISABLE: "1" } }); // no macOS ._ files
    const bundle = readFileSync(out);
    registry = await fakeRegistry({ releases: { "acme/hello@1.0.0": { version: "1.0.0", bundle, checksum: checksum(bundle) } } });
    const [result] = await run(options([dir!]));
    expect(result!.checksum).not.toBe(checksum(bundle));
    expect(result!.status).toBe("unchanged");
  });

  it("fails on a version published with different content, and still publishes the others", async () => {
    const [changed, fresh] = repo({ hello: moduleFiles("acme/hello"), other: moduleFiles("acme/other") });
    const original = tempDir();
    writeFiles(original, moduleFiles("acme/hello", { "main.nf": "process OLD {}\n" }));
    const bundle = createBundle(await readModuleFiles(original));
    registry = await fakeRegistry({ releases: { "acme/hello@1.0.0": { version: "1.0.0", bundle, checksum: checksum(bundle) } } });
    const results = await run(options([changed!, fresh!]));
    expect(results.map((r) => r.status)).toEqual(["conflict", "published"]);
    expect(results[0]!.messages[0]).toContain("Bump the version");
  });
  it("treats a revoked version as a conflict", async () => {
    const [dir] = repo({ hello: moduleFiles("acme/hello") });
    const bundle = createBundle(await readModuleFiles(dir!));
    registry = await fakeRegistry({ releases: { "acme/hello@1.0.0": { version: "1.0.0", bundle, checksum: checksum(bundle), status: "REVOKED" } } });
    expect((await run(options([dir!])))[0]!.status).toBe("conflict");
  });

  it("treats a 404 that is not the registry's NOT_FOUND as an error", async () => {
    registry = await fakeRegistry();
    const [dir] = repo({ hello: moduleFiles("acme/hello") });
    const wrong = new Registry({ url: `${registry.url}/wrong`, attempts: 1 });
    const [result] = await run(options([dir!], { registry: wrong, dryRun: true }));
    expect(result!.status).toBe("error");
  });

  it("reports a registry error instead of assuming the version is new", async () => {
    registry = await fakeRegistry({ failReads: 401 });
    const [dir] = repo({ hello: moduleFiles("acme/hello") });
    const [result] = await run(options([dir!]));
    expect(result!.status).toBe("error");
    expect(result!.messages[0]).toContain("HTTP 401 NOT_AUTHENTICATED");
    expect(posts()).toHaveLength(0);
  });

  it("leaves validation to the registry and reports its error, without stopping the others", async () => {
    registry = await fakeRegistry();
    const [broken, good] = repo({
      broken: { "meta.yml": "name: acme/broken\nversion: 1.0.0\n" },
      good: { "main.nf": "x", "meta.yml": "name: acme/good\nversion: 1.0.0\n" },
    });
    const results = await run(options([broken!, good!]));
    expect(results.map((r) => r.status)).toEqual(["failed", "published"]);
    expect(results[0]!.messages[0]).toContain("HTTP 400 BAD_REQUEST: Bundle is missing main.nf");
  });

  it("publishes a workflow module with its kind, requires and includes as written", async () => {
    registry = await fakeRegistry();
    const main = "include { HELLO } from 'acme/hello'\n\nworkflow GREET {\n  HELLO()\n}\n";
    const meta = "name: acme/greet\nversion: 1.0.0\nkind: Workflow\nrequires:\n  modules:\n    - acme/hello@1.0.0\n";
    const [dir] = repo({ greet: { "main.nf": main, "meta.yml": meta } });
    expect((await run(options([dir!])))[0]!.status).toBe("published");
    const bundle = readBundle(Buffer.from(posts()[0]!.body!.bundle, "base64"));
    expect(bundle.get("main.nf")!.toString()).toBe(main);
    expect(bundle.get("meta.yml")!.toString()).toBe(meta);
  });

  it("fills a missing kind from the kind input, and keeps one meta.yml sets", async () => {
    registry = await fakeRegistry();
    const main = "workflow GREET {\n}\n";
    const dirs = repo({
      greet: { "main.nf": main, "meta.yml": "name: acme/greet\nversion: 1.0.0\n" },
      hello: { "main.nf": "process HELLO {}\n", "meta.yml": "name: acme/hello\nversion: 1.0.0\nkind: Process\n" },
    });
    const results = await run(options(dirs, { defaults: { kind: "Workflow" } }));
    expect(results.map((r) => r.status)).toEqual(["published", "published"]);
    const metas = posts().map((p) => readBundle(Buffer.from(p.body!.bundle, "base64")).get("meta.yml")!.toString());
    expect(metas).toContain("name: acme/greet\nversion: 1.0.0\nkind: Workflow\n");
    expect(metas).toContain("name: acme/hello\nversion: 1.0.0\nkind: Process\n");
  });

  it("reports the registry's error for a subworkflow without kind: Workflow", async () => {
    registry = await fakeRegistry();
    const main = "include { HELLO } from '../../modules/hello/main'\n\nworkflow GREET {\n  HELLO()\n}\n";
    const [dir] = repo({ greet: { "main.nf": main, "meta.yml": "name: acme/greet\nversion: 1.0.0\n" } });
    const [result] = await run(options([dir!]));
    expect(result).toMatchObject({ status: "failed", messages: [expect.stringContaining("kind is 'Process' but main.nf does not declare a process block")] });
  });

  it("needs a name and a version to address the release", async () => {
    registry = await fakeRegistry();
    const [dir] = repo({ hello: { "main.nf": "x", "meta.yml": "name: hello\n" } });
    const [result] = await run(options([dir!]));
    expect(result!.status).toBe("invalid");
    expect(posts()).toHaveLength(0);
  });
  it("reports the second of two modules with the same name and version", async () => {
    registry = await fakeRegistry();
    const dirs = repo({ a: moduleFiles("acme/hello"), b: moduleFiles("acme/hello", { "main.nf": "different" }) });
    const results = await run(options(dirs, { concurrency: 1 }));
    expect(results.map((r) => r.status)).toEqual(["published", "conflict"]);
    expect(results[1]!.messages[0]).toContain("different content");
  });
  it("fills a missing namespace, version and license, nf-core style", async () => {
    registry = await fakeRegistry();
    const [dir] = repo({ fastqc: { "main.nf": "x", "README.md": "x", "meta.yml": "name: fastqc\ndescription: QC\n" } });
    const [result] = await run(options([dir!], { defaults: { namespace: "nf-core", version: "0.1.0", license: "MIT" } }));
    expect(result).toMatchObject({ name: "nf-core/fastqc", version: "0.1.0", status: "published" });
    expect(readFileSync(join(dir!, "meta.yml"), "utf8")).toBe("name: fastqc\ndescription: QC\n");
  });

  it("fills a version or license key that has no value", async () => {
    registry = await fakeRegistry();
    const [dir] = repo({ hello: { "main.nf": "x", "meta.yml": "name: acme/hello\nversion:\nlicense: ''\n" } });
    const [result] = await run(options([dir!], { defaults: { version: "0.1.0", license: "MIT" } }));
    expect(result).toMatchObject({ version: "0.1.0", status: "published" });
    expect(readBundle(Buffer.from(posts()[0]!.body!.bundle, "base64")).get("meta.yml")!.toString()).toMatch(/^license: '?MIT'?$/m);
  });

  it("keeps unquoted numeric versions as written", async () => {
    registry = await fakeRegistry();
    const versions = ["1.10", "1.0", "2"];
    const dirs = repo(Object.fromEntries(versions.map((v, i) => [`m${i}`, { "main.nf": "x", "meta.yml": `name: acme/m${i}\nversion: ${v}\n` }])));
    const results = await run(options(dirs, { dryRun: true }));
    expect(results.map((r) => r.version)).toEqual(versions);
  });
  it("writes a numeric-looking default version as a string", async () => {
    registry = await fakeRegistry();
    const [dir] = repo({ hello: { "main.nf": "x", "meta.yml": "name: acme/hello\n" } });
    const [result] = await run(options([dir!], { defaults: { version: "1.10" } }));
    expect(result).toMatchObject({ version: "1.10", status: "published" });
    const meta = readBundle(Buffer.from(posts()[0]!.body!.bundle, "base64")).get("meta.yml")!.toString();
    expect(meta).toBe('name: acme/hello\nversion: "1.10"\n');
  });

  it("names a module after its path below the namespace folder", async () => {
    registry = await fakeRegistry();
    const [dir] = repo({ "modules/nf-core/bwa/mem": moduleFiles("bwa_mem") });
    const [result] = await run(options([dir!], { dryRun: true, defaults: { namespace: "nf-core" } }));
    expect(result!.name).toBe("nf-core/bwa/mem");
  });

  it("generates a README.md from meta.yml when asked", async () => {
    registry = await fakeRegistry();
    const meta = "name: fastqc\ndescription: QC\nkeywords: [qc]\ntools:\n  - fastqc:\n      description: |\n        FastQC.\n        More.\n      homepage: https://example.org\n";
    const [dir] = repo({ fastqc: { "main.nf": "x", "meta.yml": meta } });
    const defaults = { namespace: "nf-core", version: "0.1.0", license: "MIT", generateReadme: true };
    const [result] = await run(options([dir!], { defaults }));
    expect(result!.status).toBe("published");
    const readme = readBundle(Buffer.from(posts()[0]!.body!.bundle, "base64")).get("README.md")!.toString();
    expect(readme).toBe("# nf-core/fastqc\n\nQC\n\nKeywords: qc\n\n## Tools\n\n- [fastqc](https://example.org): FastQC.\n\n## License\n\nMIT\n");
  });

  it("ignores a generated README.md when the published bundle has none", async () => {
    const files = { "main.nf": "x", "meta.yml": "name: acme/hello\nversion: 1.0.0\ndescription: x\nlicense: MIT\n" };
    const [dir] = repo({ hello: files });
    const bundle = createBundle(await readModuleFiles(dir!));
    registry = await fakeRegistry({ releases: { "acme/hello@1.0.0": { version: "1.0.0", bundle, checksum: checksum(bundle) } } });
    expect((await run(options([dir!], { defaults: { generateReadme: true } })))[0]!.status).toBe("unchanged");
  });

  it("re-checks content when another run publishes the same version first", async () => {
    const [same, other] = repo({ a: moduleFiles("acme/a"), b: moduleFiles("acme/b") });
    const bundle = createBundle(await readModuleFiles(same!));
    registry = await fakeRegistry({ raceOnPublish: { version: "1.0.0", bundle, checksum: checksum(bundle) } });
    const results = await run(options([same!, other!]));
    // a: the racing release has the same content; b: it has a's content, so it differs
    expect(results.map((r) => r.status)).toEqual(["unchanged", "conflict"]);
    expect(results[1]!.messages[0]).toContain("different content");
  });

  it("reports a publish failure and carries on", async () => {
    registry = await fakeRegistry();
    const dirs = repo({ a: moduleFiles("acme/a"), b: moduleFiles("acme/b") });
    const results = await run(options(dirs, { registry: new Registry({ url: registry.url, token: "wrong", attempts: 1 }) }));
    expect(results.map((r) => r.status)).toEqual(["failed", "failed"]);
    expect(results[0]!.messages[0]).toContain("HTTP 401");
  });
});
