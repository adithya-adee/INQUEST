// Little-endian byte helpers. Integers only: u64/i64 are BigInt.

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function u8(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > 0xff) throw new RangeError(`u8 out of range: ${n}`);
  return Uint8Array.of(n);
}

export function u32(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > 0xffff_ffff) throw new RangeError(`u32 out of range: ${n}`);
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}

export const U64_MAX = (1n << 64n) - 1n;
export const I64_MIN = -(1n << 63n);
export const I64_MAX = (1n << 63n) - 1n;

export function u64(n: bigint): Uint8Array {
  if (n < 0n || n > U64_MAX) throw new RangeError(`u64 out of range: ${n}`);
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
}

export function i64(n: bigint): Uint8Array {
  if (n < I64_MIN || n > I64_MAX) throw new RangeError(`i64 out of range: ${n}`);
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, n, true);
  return b;
}

/** u32 length prefix followed by the bytes. */
export function vec(bytes: Uint8Array): Uint8Array {
  return concatBytes([u32(bytes.length), bytes]);
}

export function utf8(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

export function toHex(b: ArrayLike<number>): string {
  return Buffer.from(Uint8Array.from(b)).toString("hex");
}

export function fromHex(hex: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})*$/.test(hex)) throw new Error(`invalid lowercase hex: ${hex}`);
  return new Uint8Array(Buffer.from(hex, "hex"));
}

/** Strict little-endian reader: every read is bounds-checked. */
export class Reader {
  private off = 0;
  constructor(private readonly buf: Uint8Array) {}

  get offset(): number {
    return this.off;
  }
  get remaining(): number {
    return this.buf.length - this.off;
  }

  bytes(n: number): Uint8Array {
    if (n < 0 || this.off + n > this.buf.length) {
      throw new RangeError(`read past end: need ${n} at ${this.off}, have ${this.remaining}`);
    }
    const out = this.buf.slice(this.off, this.off + n);
    this.off += n;
    return out;
  }
  u8(): number {
    return this.bytes(1)[0] as number;
  }
  u32(): number {
    const b = this.bytes(4);
    return new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true);
  }
  u64(): bigint {
    const b = this.bytes(8);
    return new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, true);
  }
  i64(): bigint {
    const b = this.bytes(8);
    return new DataView(b.buffer, b.byteOffset, 8).getBigInt64(0, true);
  }
  vec(): Uint8Array {
    return this.bytes(this.u32());
  }
  string(): string {
    return new TextDecoder("utf-8", { fatal: true }).decode(this.vec());
  }
  end(): void {
    if (this.remaining !== 0) throw new RangeError(`${this.remaining} trailing bytes`);
  }
}
