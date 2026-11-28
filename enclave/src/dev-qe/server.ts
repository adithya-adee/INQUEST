// Local Quoting Service HTTP API (development only):
//   GET  /health -> {ok:true}
//   GET  /root   -> {name, pem, fingerprint: "sha256:<hex>"}
//   POST /quote  {quote_hex} (dstack simulator quote, or its 632-byte header||body)
//                -> {quote_hex} complete signed TDX v4 quote
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { fromHex, toHex } from "@inquest/publisher";
import { fingerprintOf } from "../dcap.js";
import { toPem } from "./x509.js";
import { DEV_ROOT_NAME, type DevPki } from "./pki.js";
import { signQuote } from "./sign.js";

export const DEFAULT_QE_PORT = 8091;
const MAX_BODY = 64 * 1024;

function send(res: ServerResponse, status: number, body: unknown) {
  const s = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(s) });
  res.end(s);
}

async function body(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > MAX_BODY) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function createQeServer(pki: DevPki): Server {
  const root = { name: DEV_ROOT_NAME.cn, pem: toPem(pki.root.cert.raw), fingerprint: fingerprintOf(pki.root.cert) };
  return createServer((req, res) => {
    void (async () => {
      const path = new URL(req.url ?? "/", "http://localhost").pathname;
      try {
        if (req.method === "GET" && path === "/health") return send(res, 200, { ok: true });
        if (req.method === "GET" && path === "/root") return send(res, 200, root);
        if (req.method === "POST" && path === "/quote") {
          const b = (await body(req)) as { quote_hex?: unknown } | null;
          const hex = typeof b?.quote_hex === "string" ? b.quote_hex.replace(/^0x/, "").toLowerCase() : "";
          if (!hex) return send(res, 400, { error: "body must be {quote_hex}" });
          return send(res, 200, { quote_hex: toHex(signQuote(pki, fromHex(hex))) });
        }
        return send(res, 404, { error: "not found" });
      } catch (e) {
        const status = (e as { status?: number }).status ?? 400;
        return send(res, status, { error: (e as Error).message.slice(0, 200) });
      }
    })();
  });
}
