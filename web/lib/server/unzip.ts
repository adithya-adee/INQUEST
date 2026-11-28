// Safe unzip for evidence packs (server only). Reads the central directory, validates every entry
// before extracting anything, and enforces the size limits while inflating, so a zip bomb or a
// lying header can't allocate past the limits. Never touches the filesystem: entries come back as
// bytes keyed by name.
//
// A pack zip holds manifest.json and PDFs at the top level, nothing else. Refused, each with a
// message that says how to fix it: not a zip (or zip64, encrypted, an unknown compression method,
// a bad CRC); a path that leaves the pack (.., absolute, drive letter); a symlink; an entry in a
// folder; another file type; too many entries; a file over the per-file limit; more than the total
// limit unzipped; no manifest.json; an upload over the upload limit.
import "server-only";
import { crc32, inflateRawSync } from "node:zlib";

export const ZIP_LIMITS = {
  maxZipBytes: 20 * 1024 * 1024,
  maxEntries: 20,
  maxFileBytes: 10 * 1024 * 1024,
  maxTotalBytes: 20 * 1024 * 1024,
};
export type ZipLimits = typeof ZIP_LIMITS;

export type UnzipCode =
  | "too_large"
  | "not_zip"
  | "traversal"
  | "symlink"
  | "folder"
  | "file_type"
  | "too_many"
  | "file_too_large"
  | "too_big_unzipped"
  | "no_manifest";

export class UnzipError extends Error {
  constructor(
    readonly code: UnzipCode,
    message: string,
  ) {
    super(message);
  }
}

export interface UnzippedPack {
  /** manifest.json and every PDF, by name. */
  files: Map<string, Uint8Array>;
}

const MB = 1024 * 1024;
export const mb = (n: number) => `${(n / MB).toFixed(1)} MB`;

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;
const HOST_UNIX = 3;

const notZip = (why?: string) =>
  new UnzipError("not_zip", `That file isn't a zip we can open${why ? ` (${why})` : ""}. Zip the pack's manifest.json and PDFs and try again.`);

function findEocd(buf: Buffer): number {
  // EOCD is 22 bytes plus an optional comment of up to 65535 bytes.
  const stop = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= stop; i--) if (buf.readUInt32LE(i) === SIG_EOCD) return i;
  return -1;
}

/** A path that would leave the pack: "..", absolute, a drive letter, or a UNC/backslash root. */
function leavesPack(name: string): boolean {
  if (/^[A-Za-z]:/.test(name) || name.startsWith("/") || name.startsWith("\\")) return true;
  return name.split(/[\\/]/).some((seg) => seg === "..");
}

interface Central {
  name: string;
  method: number;
  crc: number;
  compressed: number;
  size: number;
  localOffset: number;
}

export function safeUnzip(input: Uint8Array, limits: ZipLimits = ZIP_LIMITS): UnzippedPack {
  const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (buf.length > limits.maxZipBytes) {
    throw new UnzipError("too_large", `That zip is ${mb(buf.length)}. Packs can be up to ${mb(limits.maxZipBytes)}.`);
  }
  if (buf.length < 22) throw notZip();
  const eocd = findEocd(buf);
  if (eocd < 0) throw notZip();
  const disk = buf.readUInt16LE(eocd + 4);
  const cdDisk = buf.readUInt16LE(eocd + 6);
  const countHere = buf.readUInt16LE(eocd + 8);
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (disk !== 0 || cdDisk !== 0 || countHere !== count) throw notZip("split archives aren't supported");
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw notZip("zip64 isn't supported");
  if (cdOffset + cdSize > eocd) throw notZip("the directory is damaged");
  if (count > limits.maxEntries) {
    throw new UnzipError("too_many", `That zip has ${count} files. A pack has manifest.json and at most ${limits.maxEntries - 1} PDFs.`);
  }

  // Pass 1: validate every central-directory entry before extracting anything.
  const entries: Central[] = [];
  const seen = new Set<string>();
  let declaredTotal = 0;
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== SIG_CENTRAL) throw notZip("the directory is damaged");
    const madeBy = buf.readUInt16LE(p + 4);
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compressed = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const external = buf.readUInt32LE(p + 38);
    const localOffset = buf.readUInt32LE(p + 42);
    if (p + 46 + nameLen > eocd) throw notZip("the directory is damaged");
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;

    if (leavesPack(name)) {
      throw new UnzipError("traversal", `The zip contains a path that leaves the pack (${name}). Zip the files themselves, not a folder above them.`);
    }
    const unixMode = madeBy >> 8 === HOST_UNIX ? (external >>> 16) & S_IFMT : 0;
    if (unixMode === S_IFLNK) throw new UnzipError("symlink", `The zip contains a link (${name}). Add the real file instead.`);
    if (name.includes("/") || name.includes("\\")) {
      throw new UnzipError("folder", `Put manifest.json and the PDFs at the top of the zip, not inside a folder (${name}).`);
    }
    if (name !== "manifest.json" && !/\.pdf$/i.test(name)) {
      throw new UnzipError("file_type", `Only manifest.json and PDF files can be in a pack (found ${name}).`);
    }
    if (flags & 0x1) throw notZip(`${name} is encrypted`);
    if (method !== 0 && method !== 8) throw notZip(`${name} uses an unsupported compression method`);
    if (compressed === 0xffffffff || size === 0xffffffff) throw notZip("zip64 isn't supported");
    if (seen.has(name)) throw notZip(`${name} appears twice`);
    seen.add(name);
    if (size > limits.maxFileBytes) {
      throw new UnzipError("file_too_large", `${name} is ${mb(size)}. Each file can be up to ${mb(limits.maxFileBytes)}.`);
    }
    declaredTotal += size;
    if (declaredTotal > limits.maxTotalBytes) throw tooBig(limits);
    entries.push({ name, method, crc, compressed, size, localOffset });
  }
  if (!seen.has("manifest.json")) {
    throw new UnzipError("no_manifest", "The zip has no manifest.json. Add it at the top level next to the PDFs.");
  }

  // Pass 2: extract, enforcing the limits on real output (headers can lie).
  const files = new Map<string, Uint8Array>();
  let total = 0;
  for (const e of entries) {
    const at = e.localOffset;
    if (at + 30 > cdOffset || buf.readUInt32LE(at) !== SIG_LOCAL) throw notZip(`${e.name} is damaged`);
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    const end = start + e.compressed;
    if (end > cdOffset) throw notZip(`${e.name} is damaged`);
    const raw = buf.subarray(start, end);
    const budget = Math.min(limits.maxFileBytes, limits.maxTotalBytes - total);
    let data: Buffer;
    if (e.method === 0) {
      data = raw;
    } else {
      try {
        // maxOutputLength stops inflation as soon as the output would pass the budget.
        data = inflateRawSync(raw, { maxOutputLength: Math.max(1, budget) });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE" || err instanceof RangeError) {
          throw budget === limits.maxFileBytes
            ? new UnzipError("file_too_large", `${e.name} unpacks to more than ${mb(limits.maxFileBytes)}. Each file can be up to ${mb(limits.maxFileBytes)}.`)
            : tooBig(limits);
        }
        throw notZip(`${e.name} is damaged`);
      }
    }
    if (data.length > budget) throw data.length > limits.maxFileBytes ? new UnzipError("file_too_large", `${e.name} is ${mb(data.length)}. Each file can be up to ${mb(limits.maxFileBytes)}.`) : tooBig(limits);
    if (data.length !== e.size || (crc32(data) >>> 0) !== e.crc) throw notZip(`${e.name} is damaged`);
    total += data.length;
    files.set(e.name, new Uint8Array(data));
  }
  return { files };
}

function tooBig(limits: ZipLimits): UnzipError {
  return new UnzipError("too_big_unzipped", `That zip unpacks to more than ${mb(limits.maxTotalBytes)}. Packs can be up to ${mb(limits.maxTotalBytes)} unzipped.`);
}
