import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { checksum } from "../../src/bundle.ts";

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

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
}

/** The fields the registry requires, enough to exercise validation without the network. */
export const validate = new Ajv2020({ allErrors: true }).compile({
  type: "object",
  required: ["name", "version", "description", "license"],
  properties: {
    name: { type: "string", pattern: "^[a-zA-Z0-9._-]+/[a-zA-Z0-9_-]+(?:/[a-zA-Z0-9_-]+)*$" },
    version: { type: "string", pattern: "^\\d+\\.\\d+\\.\\d+(-[\\w.-]+)?$" },
  },
});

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
    const body = await read(req);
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
      if (options.raceOnPublish) {
        // another run published this version between the check and this request
        releases.set(`${name}@${call.body!.version}`, options.raceOnPublish);
        return send(409, { type: "CONFLICT", message: `Version ${call.body!.version} already exists for module ${name}` });
      }
      const bundle = Buffer.from(call.body!.bundle, "base64");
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
  return { url, calls, releases, close: () => new Promise((resolve) => server.close(resolve)) };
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

async function read(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}
