import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";

/**
 * Files of a module keyed by path relative to the module directory, `/`-separated.
 * `executable` lists the paths bundled with mode 0755; content comparisons ignore it.
 */
export class Files extends Map<string, Buffer> {
  readonly executable = new Set<string>();
}

const MODULE_INFO = ".module-info";

/**
 * Read the files `nextflow module publish` would bundle: everything under the module
 * directory except `.module-info` files, `.git` entries (a module at the repository root
 * holds the repository's own) and the vendored `modules/` directory at its root.
 */
export async function readModuleFiles(dir: string): Promise<Files> {
  const files = new Files();
  const walk = async (rel: string): Promise<void> => {
    for (const entry of await readdir(join(dir, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.name === MODULE_INFO || entry.name === ".git" || path === "modules") continue;
      if (entry.isDirectory()) await walk(path);
      else {
        // a symlink to a directory lands here too, and fails with an EISDIR that names no file
        const content = await readFile(join(dir, path)).catch((error: unknown) => {
          throw new Error(`Cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`);
        });
        files.set(path, content);
        if ((await stat(join(dir, path))).mode & 0o111) files.executable.add(path);
      }
    }
  };
  await walk("");
  return files;
}

/**
 * Build a tar.gz with sorted entries and fixed metadata, so the same files always give
 * the same bytes and the same checksum. Directory entries are left out: Nextflow creates
 * parent directories when it extracts a bundle.
 */
export function createBundle(files: Files): Buffer {
  const blocks: Buffer[] = [];
  for (const path of [...files.keys()].sort()) {
    const data = files.get(path)!;
    blocks.push(tarHeader(path, data.length, files.executable.has(path)), data, Buffer.alloc(pad(data.length)));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks), { level: 9 });
}

export function checksum(bundle: Buffer): string {
  return `sha256:${createHash("sha256").update(bundle).digest("hex")}`;
}

/** Regular files of a tar.gz bundle. Reads ustar, GNU long names and pax paths. */
export function readBundle(bundle: Buffer): Files {
  const tar = gunzipSync(bundle);
  const files = new Files();
  let longName: string | undefined;
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const size = parseInt(field(header, 124, 12).trim() || "0", 8);
    const type = String.fromCharCode(header[156] ?? 0);
    const body = tar.subarray(offset + 512, offset + 512 + size);
    offset += 512 + size + pad(size);

    if (type === "L") {
      longName = body.toString("utf8").replace(/\0+$/, "");
      continue;
    }
    if (type === "x") {
      longName = paxPath(body) ?? longName;
      continue;
    }
    if (type === "g") continue;

    // Only POSIX ustar ("ustar\0") has a name prefix; old GNU tar ("ustar ") keeps timestamps there.
    const posix = header.subarray(257, 263).toString("latin1") === "ustar\0";
    const prefix = posix ? field(header, 345, 155) : "";
    const name = longName ?? (prefix ? `${prefix}/${field(header, 0, 100)}` : field(header, 0, 100));
    longName = undefined;
    if (type !== "0" && type !== "\0") continue; // directories, links and other entries carry no content
    files.set(name.replace(/^\.\//, ""), Buffer.from(body));
  }
  return files;
}

/**
 * Whether two sets of module files have the same content. `meta.yml` is compared as parsed
 * YAML, because the registry rewrites it on import; every other file is compared byte for byte.
 */
export function sameContent(a: ReadonlyMap<string, Buffer>, b: ReadonlyMap<string, Buffer>): boolean {
  if (a.size !== b.size) return false;
  for (const [path, data] of a) {
    const other = b.get(path);
    if (!other) return false;
    if (path === "meta.yml") {
      if (!isDeepStrictEqual(parse(data.toString("utf8")), parse(other.toString("utf8")))) return false;
    } else if (!data.equals(other)) return false;
  }
  return true;
}

function pad(size: number): number {
  return (512 - (size % 512)) % 512;
}

function field(header: Buffer, start: number, length: number): string {
  const raw = header.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? length : end).toString("utf8");
}

function paxPath(body: Buffer): string | undefined {
  // Records look like "<length> <key>=<value>\n".
  for (const record of body.toString("utf8").split("\n")) {
    const match = /^\d+ path=(.*)$/.exec(record);
    if (match) return match[1];
  }
  return undefined;
}

function tarHeader(path: string, size: number, executable: boolean): Buffer {
  const header = Buffer.alloc(512);
  let name = path;
  let prefix = "";
  if (Buffer.byteLength(path) > 100) {
    // ustar's prefix holds 155 bytes, not characters: split at the last "/" that fits
    let cut = path.length;
    do cut = path.lastIndexOf("/", cut - 1);
    while (cut > 0 && Buffer.byteLength(path.slice(0, cut)) > 155);
    if (cut <= 0 || Buffer.byteLength(path.slice(cut + 1)) > 100) throw new Error(`Path too long for a module bundle: ${path}`);
    prefix = path.slice(0, cut);
    name = path.slice(cut + 1);
  }
  header.write(name, 0, 100, "utf8");
  header.write(executable ? "0000755\0" : "0000644\0", 100); // mode
  header.write("0000000\0", 108); // uid
  header.write("0000000\0", 116); // gid
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  header.write("00000000000\0", 136); // mtime
  header.write("        ", 148); // checksum placeholder
  header.write("0", 156); // regular file
  header.write("ustar\0", 257);
  header.write("00", 263);
  header.write(prefix, 345, 155, "utf8");
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return header;
}
