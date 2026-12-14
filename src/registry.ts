import type { components } from "./api/schema.d.ts";
import { checksum } from "./bundle.ts";

export type Release = components["schemas"]["ModuleRelease"];
type PublishRequest = components["schemas"]["PublishModuleReleaseRequest"];

export const DEFAULT_REGISTRY_URL = "https://registry.nextflow.io/api";

/** A registry response other than the one expected, with the registry's own message. */
export class RegistryError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "RegistryError";
    this.status = status;
    this.code = code;
  }
}

export interface RegistryOptions {
  url?: string;
  token?: string;
  /** Per-request timeout in milliseconds. */
  timeout?: number;
  /** Attempts for reads that fail with a network error, a 429 or a 5xx. Publishing is never retried. */
  attempts?: number;
}

/** Client for the module endpoints of the Nextflow registry API (openapi/registry-0.14.0.yaml). */
export class Registry {
  private readonly base: string;
  private readonly token: string | undefined;
  private readonly timeout: number;
  private readonly attempts: number;

  constructor(options: RegistryOptions = {}) {
    this.base = `${(options.url || DEFAULT_REGISTRY_URL).replace(/\/+$/, "")}/v1/modules`;
    this.token = options.token || undefined;
    this.timeout = options.timeout ?? 30_000;
    this.attempts = options.attempts ?? 3;
  }

  /** The release of `name` at `version`, or undefined when the registry has none. */
  async getRelease(name: string, version: string): Promise<Release | undefined> {
    const res = await this.read(this.path(name, version));
    if (!res.ok) {
      const error = await errorFrom(res, `Cannot look up ${name}@${version}`);
      // Only the registry's own "not found" means absent: any other 404 (a wrong registry-url,
      // a proxy page) must not make every module look new.
      if (res.status === 404 && error.code === "NOT_FOUND") return undefined;
      throw error;
    }
    const body = (await res.json()) as { release?: Release };
    if (!body.release?.checksum) throw new RegistryError(res.status, `Unexpected response looking up ${name}@${version}`);
    return body.release;
  }

  /** Download a release bundle and check it against the checksum the registry reports. */
  async download(name: string, version: string, expected: string): Promise<Buffer> {
    const res = await this.read(`${this.path(name, version)}/download`);
    if (!res.ok) throw await errorFrom(res, `Cannot download ${name}@${version}`);
    const bundle = Buffer.from(await res.arrayBuffer());
    const actual = checksum(bundle);
    if (actual !== expected) {
      throw new RegistryError(res.status, `Downloaded ${name}@${version} has checksum ${actual}, registry reports ${expected}`);
    }
    return bundle;
  }

  async publish(name: string, version: string, bundle: Buffer): Promise<Release> {
    if (!this.token) throw new Error("A registry token is required to publish");
    const request: PublishRequest = { version, bundle: bundle.toString("base64") };
    const res = await fetch(this.path(name), {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(this.timeout),
    });
    if (res.status !== 201 && res.status !== 200) throw await errorFrom(res, `Cannot publish ${name}@${version}`);
    const body = (await res.json()) as { release?: Release };
    if (!body.release) throw new RegistryError(res.status, `Unexpected response publishing ${name}@${version}`);
    return body.release;
  }

  private path(name: string, version?: string): string {
    // The name contains slashes and must be one path segment: the registry reads
    // /modules/nf-core/fastqc as module "nf-core" with version "fastqc".
    const path = `${this.base}/${encodeURIComponent(name)}`;
    return version === undefined ? path : `${path}/${encodeURIComponent(version)}`;
  }

  private async read(url: string): Promise<Response> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(this.timeout) });
        if ((res.status < 500 && res.status !== 429) || attempt >= this.attempts) return res;
        await res.body?.cancel();
      } catch (error) {
        if (attempt >= this.attempts) throw new Error(`Cannot reach the registry at ${url}: ${(error as Error).message}`, { cause: error });
      }
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** (attempt - 1)));
    }
  }
}

async function errorFrom(res: Response, context: string): Promise<RegistryError> {
  const text = await res.text().catch(() => "");
  let message = text.slice(0, 500) || res.statusText;
  let code: string | undefined;
  try {
    // The spec's Error has `code`; the live registry sends `type`.
    const body = JSON.parse(text) as { message?: string; code?: string; type?: string };
    message = body.message ?? message;
    code = body.code ?? body.type;
  } catch {
    // not JSON: keep the raw text
  }
  return new RegistryError(res.status, `${context}: HTTP ${res.status}${code ? ` ${code}` : ""}: ${message}`, code);
}
