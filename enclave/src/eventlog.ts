// dstack runtime event log (RTMR3) replay.
//
// Each RTMR3 event's digest is
//   v1: SHA-384(u32le(event_type) || ":" || event || ":" || event_payload)
//   v2: SHA-384(hex_decode(preimage))           (docs/guest-api-v0.md)
// and RTMR3 = fold(SHA-384(rtmr || digest)) from 48 zero bytes. The
// "compose-hash" event's payload is SHA-256 of the app-compose document.
import { createHash } from "node:crypto";

export interface EventLogEntry {
  imr: number;
  event_type: number;
  digest: string;
  event: string;
  event_payload: string;
  version?: number;
  preimage?: string;
}

const HEX = /^(?:[0-9a-f]{2})*$/;

export function parseEventLog(text: string): EventLogEntry[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("event_log is not JSON");
  }
  if (!Array.isArray(raw)) throw new Error("event_log is not an array");
  return raw.map((e, i) => {
    const x = e as Partial<EventLogEntry>;
    if (
      typeof x.imr !== "number" ||
      typeof x.event_type !== "number" ||
      typeof x.digest !== "string" ||
      typeof x.event !== "string" ||
      typeof x.event_payload !== "string" ||
      !HEX.test(x.digest.toLowerCase()) ||
      !HEX.test(x.event_payload.toLowerCase())
    ) {
      throw new Error(`event_log[${i}] is malformed`);
    }
    return x as EventLogEntry;
  });
}

/** The digest an RTMR3 event must carry, recomputed from its contents. */
export function expectedDigest(e: EventLogEntry): string {
  if (e.preimage !== undefined) {
    return createHash("sha384").update(Buffer.from(e.preimage, "hex")).digest("hex");
  }
  const t = Buffer.alloc(4);
  t.writeUInt32LE(e.event_type >>> 0);
  return createHash("sha384")
    .update(Buffer.concat([t, Buffer.from(":"), Buffer.from(e.event, "utf8"), Buffer.from(":"), Buffer.from(e.event_payload, "hex")]))
    .digest("hex");
}

export interface Rtmr3Replay {
  rtmr3: string;
  /** Index of the first RTMR3 event whose digest does not match its contents, if any. */
  badEvent?: number;
  composeHash?: string;
  composeHashEvents: number;
}

export function replayRtmr3(entries: readonly EventLogEntry[]): Rtmr3Replay {
  let r: Buffer = Buffer.alloc(48);
  let badEvent: number | undefined;
  const compose: string[] = [];
  entries.forEach((e, i) => {
    if (e.imr !== 3) return;
    const d = e.digest.toLowerCase();
    if (badEvent === undefined && expectedDigest(e) !== d) badEvent = i;
    if (e.event === "compose-hash") compose.push(e.event_payload.toLowerCase());
    r = createHash("sha384").update(Buffer.concat([r, Buffer.from(d, "hex")])).digest();
  });
  return {
    rtmr3: r.toString("hex"),
    composeHashEvents: compose.length,
    ...(badEvent === undefined ? {} : { badEvent }),
    ...(compose.length === 1 ? { composeHash: compose[0]! } : {}),
  };
}
