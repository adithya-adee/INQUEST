// forceHttp1 against a real TLS server that speaks both HTTP/2 and HTTP/1.1 and answers with
// the protocol the client negotiated. The cert is a throwaway self-signed one generated into a
// temp dir per run (needs `openssl`; skipped without it). Nothing key-like is committed.
//
// The h2 controls need a fetch that can negotiate HTTP/2. Node 26's bundled undici (8.x) does;
// Node 22's (6.x) never does from fetch, so on Node 22 the controls are skipped and only the
// HTTP/1.1 assertions run.
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http2 from "node:http2";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Agent, setGlobalDispatcher } from "undici";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forceHttp1, isHttp1Forced } from "../src/http1.js";

const run = promisify(execFile);
const HTTP1_TS = fileURLToPath(new URL("../src/http1.ts", import.meta.url));

function hasOpenssl(): boolean {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
const OPENSSL = hasOpenssl();
// Bundled undici 8.x (Node 26) offers h2 in ALPN from fetch; older majors do not.
const FETCH_CAN_H2 = Number(process.versions.undici?.split(".")[0] ?? 0) >= 8;

describe.skipIf(!OPENSSL)("forceHttp1 against an h2 + http/1.1 TLS server", () => {
  let dir: string;
  let certPath: string;
  let cert: Buffer;
  let server: http2.Http2SecureServer;
  let url: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "inquest-http1-"));
    certPath = join(dir, "cert.pem");
    const keyPath = join(dir, "tls.pem");
    execFileSync(
      "openssl",
      ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
        "-keyout", keyPath, "-out", certPath, "-days", "1", "-subj", "/CN=localhost",
        "-addext", "subjectAltName=IP:127.0.0.1"],
      { stdio: "ignore", timeout: 30_000 },
    );
    cert = readFileSync(certPath);
    server = http2.createSecureServer({ allowHTTP1: true, key: readFileSync(keyPath), cert }, (req, res) => {
      res.end(req.httpVersion);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server?.close(() => r()));
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  // A fresh process so the global dispatcher is the runtime default (or forceHttp1's).
  async function childFetch(callForceHttp1: boolean): Promise<string> {
    const code = [
      callForceHttp1 ? `const { forceHttp1 } = await import(${JSON.stringify(HTTP1_TS)}); forceHttp1();` : "",
      `const r = await fetch(${JSON.stringify(url)});`,
      "process.stdout.write(await r.text());",
    ].join("\n");
    const { stdout } = await run(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], {
      env: { ...process.env, NODE_EXTRA_CA_CERTS: certPath, NODE_OPTIONS: "" },
      timeout: 30_000,
    });
    return stdout;
  }

  it.skipIf(!FETCH_CAN_H2)("control: the runtime's default fetch negotiates HTTP/2", async () => {
    expect(await childFetch(false)).toBe("2.0");
  });

  it("forceHttp1() with no options makes the default fetch use HTTP/1.1", async () => {
    expect(await childFetch(true)).toBe("1.1");
  });

  // In-process: the control must run before forceHttp1 installs its Agent.
  it.skipIf(!FETCH_CAN_H2)("control: a global dispatcher that allows h2 gets HTTP/2", async () => {
    setGlobalDispatcher(new Agent({ allowH2: true, connect: { ca: cert } }));
    expect(await (await fetch(url)).text()).toBe("2.0");
  });

  it("forceHttp1 installs an HTTP/1.1-only global dispatcher honoured by global fetch", async () => {
    expect(isHttp1Forced()).toBe(false);
    const agent = forceHttp1({ connect: { ca: cert } });
    expect(isHttp1Forced()).toBe(true);
    expect(await (await fetch(url)).text()).toBe("1.1");
    expect(forceHttp1()).toBe(agent); // idempotent
  });
});
