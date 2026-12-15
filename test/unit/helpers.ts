import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { buffer } from "node:stream/consumers";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { checksum, readBundle } from "../../src/bundle.ts";

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "nf-publish-test-"));
}

export function writeFiles(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

export function moduleFiles(name: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    "main.nf": "process HELLO {\n  script:\n  'echo hello'\n}\n",
    "meta.yml": `name: ${name}\nversion: 1.0.0\ndescription: Say hello\nlicense: MIT\n`,
    "README.md": "# hello\n",
    ...extra,
  };
}

export interface Stored {
  version: string;
  bundle: Buffer;
  checksum: string;
  status?: "PUBLISHED" | "REVOKED";
}

export interface Call {
  method: string;
  url: string;
  authorization?: string;
  body?: { version: string; bundle: string };
}

/** In-memory registry that serves the module endpoints the action uses. */
export async function fakeRegistry(options: { releases?: Record<string, Stored>; failReads?: number; raceOnPublish?: Stored } = {}) {
  const releases = new Map(Object.entries(options.releases ?? {}));
  const calls: Call[] = [];
  const server = createServer(async (req, res) => {
    const body = await buffer(req);
    const call: Call = { method: req.method!, url: req.url!, authorization: req.headers.authorization };
    if (body.length) call.body = JSON.parse(body.toString());
    calls.push(call);
    const send = (status: number, json: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));

    if (options.failReads !== undefined && req.method === "GET") return send(options.failReads, { type: "NOT_AUTHENTICATED", message: "nope" });
    const match = /^\/api\/v1\/modules\/([^/]+)(?:\/([^/]+))?(\/download)?$/.exec(req.url!);
    if (!match) return res.writeHead(404, { "content-type": "text/html" }).end("<h1>Not Found</h1>");
    const name = decodeURIComponent(match[1]!);
    const version = match[2] && decodeURIComponent(match[2]);

    if (req.method === "POST") {
      if (call.authorization !== "Bearer secret") return send(401, { type: "NOT_AUTHENTICATED", message: "bad token" });
      // another run published this version between the check and this request
      if (options.raceOnPublish) releases.set(`${name}@${call.body!.version}`, options.raceOnPublish);
      const bundle = Buffer.from(call.body!.bundle, "base64");
      if (releases.has(`${name}@${call.body!.version}`)) {
        return send(409, { type: "CONFLICT", message: `Version ${call.body!.version} already exists for module ${name}` });
      }
      const files = readBundle(bundle);
      const main = files.get("main.nf")?.toString();
      if (main === undefined) return send(400, { type: "BAD_REQUEST", message: "Bundle is missing main.nf" });
      // The registry checks main.nf against the meta.yml kind, which defaults to Process.
      const kind = parse(files.get("meta.yml")?.toString() ?? "")?.kind ?? "Process";
      const namedWorkflow = /^\s*workflow\s+\w+\s*\{/m.test(main);
      if (kind === "Workflow" && !namedWorkflow) {
        return send(400, { type: "BAD_REQUEST", message: "kind is 'Workflow' but main.nf does not declare a workflow block" });
      }
      if (kind === "Process" && namedWorkflow && !/^\s*process\s+\w+\s*\{/m.test(main)) {
        return send(400, { type: "BAD_REQUEST", message: "kind is 'Process' but main.nf does not declare a process block" });
      }
      const stored = { version: call.body!.version, bundle, checksum: checksum(bundle) };
      releases.set(`${name}@${stored.version}`, stored);
      return send(201, { release: release(stored), downloadUrl: "x" });
    }
    const stored = releases.get(`${name}@${version}`);
    if (!stored) return send(404, { type: "NOT_FOUND", message: `Module release not found: ${name}@${version}` });
    if (match[3]) return res.writeHead(200, { "content-type": "application/gzip" }).end(stored.bundle);
    return send(200, { release: release(stored) });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  return { url, calls, close: () => new Promise((resolve) => server.close(resolve)) };
}

function release(stored: Stored) {
  return {
    id: "1",
    version: stored.version,
    checksum: stored.checksum,
    status: stored.status ?? "PUBLISHED",
    downloadCount: 0,
    createdAt: "2026-01-01T00:00:00Z",
  };
}
