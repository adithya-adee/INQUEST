// Tests for the enclave hardening follow-up: code pins + event-log replay,
// --send refusal, dstack socket preflight, QE client errors, duplicate chain
// check, compose env allow-list.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, type X509Certificate } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ALLOWED_ENV,
  DstackSocketError,
  assertEnvironmentAllowed,
  assertMeasuredCompose,
  createIdentity,
  expectedDigest,
  httpQuoteSigner,
  parseEventLog,
  parseTdxQuote,
  preflightDstackSocket,
  renderCompose,
  replayRtmr3,
  signQuote,
  toPem,
  verifyAttestation,
  verifyQuoteChain,
  type Attestation,
  type EventLogEntry,
  type FsProbe,
} from "../src/index.js";
import { CODE_HASH, DEV_ROOTS, PKI, SIM, SIM_QUOTE, memoryQe, mockDstack } from "./helpers.js";

const failed = (r: { checks: { name: string; ok: boolean }[] }) => r.checks.filter((c) => !c.ok).map((c) => c.name);
const LOG: EventLogEntry[] = parseEventLog(SIM.event_log);
const COMPOSE_HASH = "c143116fef3940e7f776bfc0919c256232ae5338a6e948c96b711e0b2383483a";

let A: Attestation;
beforeAll(async () => {
  A = (await createIdentity(mockDstack().client, CODE_HASH, { qe: memoryQe })).attestation;
});

describe("event log replay (finding 1)", () => {
  it("the simulator's event log replays to the quote's RTMR3 and carries one compose-hash", () => {
    const r = replayRtmr3(LOG);
    expect(r.rtmr3).toBe(SIM.measurement_hex);
    expect(r.badEvent).toBeUndefined();
    expect(r.composeHash).toBe(COMPOSE_HASH);
    expect(r.composeHashEvents).toBe(1);
  });

  it("every RTMR3 digest matches its contents (v1 format)", () => {
    for (const e of LOG.filter((e) => e.imr === 3)) expect(expectedDigest(e)).toBe(e.digest);
  });

  it("v2 events are checked against their preimage", () => {
    const pre = "00".repeat(10);
    const e: EventLogEntry = { imr: 3, event_type: 1, event: "x", event_payload: "", digest: createHash("sha384").update(Buffer.from(pre, "hex")).digest("hex"), preimage: pre };
    expect(expectedDigest(e)).toBe(e.digest);
  });

  it("a tampered compose-hash payload is caught (digest no longer matches)", () => {
    const log = LOG.map((e) => (e.event === "compose-hash" ? { ...e, event_payload: "00".repeat(32) } : e));
    expect(replayRtmr3(log).badEvent).toBe(LOG.findIndex((e) => e.event === "compose-hash"));
  });

  it("dropping an event changes the replay", () => {
    const i = LOG.findIndex((e) => e.event === "instance-id");
    expect(replayRtmr3(LOG.filter((_, j) => j !== i)).rtmr3).not.toBe(SIM.measurement_hex);
  });

  it.each([["not json", "{"], ["not an array", "{}"], ["bad entry", '[{"imr":3}]']])("parseEventLog rejects %s", (_n, t) => {
    expect(() => parseEventLog(t)).toThrow(/event_log/);
  });
});

describe("code pins (finding 1)", () => {
  it("without a pin: cryptographic PASS but codePinned=false, RTMR3 not pinned", () => {
    const v = verifyAttestation(A, { trustRoots: DEV_ROOTS });
    expect(failed(v)).toEqual([]);
    expect(v.codePinned).toBe(false);
    expect(v.registers!.find((r) => r.name === "RTMR3")!.expected).toBeUndefined();
    expect(v.composeHash).toBe(COMPOSE_HASH);
  });

  it("--expect-rtmr3 pins the code (pass and fail)", () => {
    const ok = verifyAttestation(A, { trustRoots: DEV_ROOTS, expect: { rtmr3: SIM.measurement_hex } });
    expect(failed(ok)).toEqual([]);
    expect(ok.codePinned).toBe(true);
    const bad = verifyAttestation(A, { trustRoots: DEV_ROOTS, expect: { rtmr3: "00".repeat(48) } });
    expect(failed(bad)).toEqual(["RTMR3 = expected value"]);
  });

  it("--expect-compose-hash replays the event log (pass and fail)", () => {
    const ok = verifyAttestation(A, { trustRoots: DEV_ROOTS, expect: { composeHash: COMPOSE_HASH.toUpperCase() } });
    expect(failed(ok)).toEqual([]);
    expect(ok.codePinned).toBe(true);
    const bad = verifyAttestation(A, { trustRoots: DEV_ROOTS, expect: { composeHash: "11".repeat(32) } });
    expect(failed(bad)).toEqual(["compose-hash event = expected"]);
  });

  it("a forged event log fails the replay and the compose pin", () => {
    const forged = JSON.stringify(LOG.map((e) => (e.event === "compose-hash" ? { ...e, event_payload: "11".repeat(32) } : e)));
    const v = verifyAttestation({ ...A, event_log: forged }, { trustRoots: DEV_ROOTS, expect: { composeHash: "11".repeat(32) } });
    expect(failed(v)).toEqual(["event log replays to RTMR3", "compose-hash event = expected"]);
  });

  it("an unparseable event log fails", () => {
    const v = verifyAttestation({ ...A, event_log: "nope" }, { trustRoots: DEV_ROOTS });
    expect(failed(v)).toEqual(["event log replays to RTMR3"]);
  });
});

describe("verify-enclave CLI (finding 1)", () => {
  let server: Server;
  let url: string;
  let dir: string;
  let rootPem: string;
  const script = fileURLToPath(new URL("../scripts/verify-enclave.ts", import.meta.url));
  // Async spawn: the attestation server runs in this process, so a sync spawn would deadlock.
  const run = (...args: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, ["--import", "tsx", script, "--url", url, "--trust-roots", rootPem, ...args], {
        env: { PATH: process.env.PATH ?? "" },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
      child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "inquest-verify-"));
    rootPem = join(dir, "root.cert.pem"); // public certificate only
    writeFileSync(rootPem, toPem(PKI.root.cert.raw));
    server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(A));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  });

  it("without a code pin: PASS for crypto only, RTMR3 not pinned, exit 0", async () => {
    const r = await run();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("RESULT: PASS (cryptographic checks only; code measurement NOT pinned)");
    expect(r.stdout).toMatch(/RTMR3 .*\(gate measurement, not pinned\)/);
  });

  it("refuses --send without a code pin, before touching RPC or the admin key", async () => {
    const r = await run("--send", "--rpc", "http://127.0.0.1:1");
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/refusing --send: the code measurement is not pinned/);
  });

  it("with --expect-compose-hash it passes the pin gate (then fails only on the unreachable RPC)", async () => {
    const r = await run("--expect-compose-hash", COMPOSE_HASH, "--send", "--rpc", "http://127.0.0.1:1");
    expect(r.stdout).toContain("RESULT: PASS\n");
    expect(r.stdout).toMatch(/compose-hash +c143116f.* \(pinned ✓\)/);
    expect(r.stderr).not.toMatch(/refusing --send/);
    expect(r.status).toBe(1);
  });

  it("a wrong --expect-rtmr3 fails with exit 1", async () => {
    const r = await run("--expect-rtmr3", "00".repeat(48));
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("✗ RTMR3 = expected value");
  });

  it("rejects a malformed pin", async () => {
    const r = await run("--expect-compose-hash", "abc");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/must be 32 bytes of hex/);
  });
});

describe("dstack socket preflight (finding 3)", () => {
  const fake = (o: { exists?: string[]; denied?: boolean }): FsProbe => ({
    exists: (p) => (o.exists ?? []).includes(p),
    accessRw: () => {
      if (o.denied) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    },
    stat: () => ({ uid: 0, gid: 0, mode: 0o140600 }),
  });
  const ids = { uid: 1000, gid: 1000 };

  it("skips the socket when the simulator endpoint is set", () => {
    expect(preflightDstackSocket({ DSTACK_SIMULATOR_ENDPOINT: "http://127.0.0.1:8090" }, fake({}), ids)).toBe("simulator");
  });

  it("returns the first existing, usable socket", () => {
    expect(preflightDstackSocket({}, fake({ exists: ["/run/dstack.sock"] }), ids)).toBe("/run/dstack.sock");
  });

  it("fails clearly when no socket is mounted", () => {
    expect(() => preflightDstackSocket({}, fake({}), ids)).toThrow(DstackSocketError);
    expect(() => preflightDstackSocket({}, fake({}), ids)).toThrow(/no dstack socket found .*Mount it/);
  });

  it("fails clearly on a root-only socket, naming uid, owner, mode and the compose override", () => {
    const f = fake({ exists: ["/var/run/dstack.sock"], denied: true });
    expect(() => preflightDstackSocket({}, f, ids)).toThrow(
      /\/var\/run\/dstack.sock is not readable\/writable by uid 1000 gid 1000 \(socket owner 0:0, mode 600\): EACCES.*group_add.*user: "0:0"/,
    );
  });
});

describe("qe-client errors (nit)", () => {
  it("times out with a clear message", async () => {
    const hanging = ((_u: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch;
    await expect(httpQuoteSigner("http://127.0.0.1:8091", hanging, 30).sign(new Uint8Array(1))).rejects.toThrow(
      /quoting service http:\/\/127.0.0.1:8091 timed out after 30 ms/,
    );
  });

  it("reports status and a non-JSON body", async () => {
    const html = (async () => new Response("<html>bad gateway</html>", { status: 502 })) as typeof fetch;
    await expect(httpQuoteSigner("http://h", html).sign(new Uint8Array(1))).rejects.toThrow(/returned 502: non-JSON body: <html>bad gateway/);
  });

  it("reports the service's JSON error", async () => {
    const err = (async () => new Response(JSON.stringify({ error: "not a TDX quote" }), { status: 400 })) as typeof fetch;
    await expect(httpQuoteSigner("http://h", err).sign(new Uint8Array(1))).rejects.toThrow(/returned 400: not a TDX quote/);
  });

  it("reports an unreachable service", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await expect(httpQuoteSigner("http://h", down).sign(new Uint8Array(1))).rejects.toThrow(/unreachable: fetch failed/);
  });
});

describe("dcap: a malformed PCK chain is reported once (nit)", () => {
  it("one 'PCK chain parses' failure", () => {
    const bogus = { ...PKI, pck: { cert: { raw: Buffer.from("not a certificate") } as unknown as X509Certificate, key: PKI.pck.key } };
    const r = verifyQuoteChain(parseTdxQuote(signQuote(bogus, SIM_QUOTE)), DEV_ROOTS);
    expect(r.checks.filter((c) => c.name === "PCK chain parses")).toHaveLength(1);
    expect(failed(r)).toEqual(["PCK chain parses"]);
  });
});

describe("compose env allow-list and image comments (nit)", () => {
  const ref = `ghcr.io/inquest/inquest-enclave@sha256:${"ab".repeat(32)}`;
  const compose = (env: string, image = `image: ${ref}`) => `services:\n  e:\n    ${image}\n    environment:\n${env}    restart: unless-stopped\n`;

  it("the template's environment names are exactly the allow-list", async () => {
    const { readFileSync } = await import("node:fs");
    const t = readFileSync(new URL("../docker-compose.yml", import.meta.url), "utf8");
    expect(new Set(assertEnvironmentAllowed(t))).toEqual(ALLOWED_ENV);
  });

  it("keeps a trailing comment on the image line", () => {
    const out = renderCompose(compose("      - API_KEY\n", "image: inquest-enclave@sha256:" + "0".repeat(64) + "  # pinned at deploy"), ref);
    expect(out).toContain(`image: ${ref}  # pinned at deploy`);
  });

  it.each([
    ["NODE_OPTIONS", "      - NODE_OPTIONS\n", /NODE_OPTIONS is not allow-listed/],
    ["DSTACK_SIMULATOR_ENDPOINT", "      - DSTACK_SIMULATOR_ENDPOINT\n", /not allow-listed/],
    ["a literal value", "      - API_KEY=abc\n", /bare names/],
    ["map form", "      API_KEY: abc\n", /bare names/],
  ])("rejects %s", (_n, env, re) => {
    expect(() => assertMeasuredCompose(compose(env))).toThrow(re);
  });

  it("rejects inline environment and env_file", () => {
    expect(() => assertEnvironmentAllowed("    environment: [API_KEY]\n")).toThrow(/block list/);
    expect(() => assertEnvironmentAllowed("    env_file: x\n")).toThrow(/env_file/);
  });

  it("accepts allow-listed names with comments and blank lines", () => {
    expect(assertMeasuredCompose(compose("      - API_KEY # sealed\n\n      # note\n      - RPC_URL\n"))).toBe(ref);
  });
});
