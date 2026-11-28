// forceHttp1(): make Node's global fetch speak HTTP/1.1 only.
//
// Why: Node 26's built-in fetch (bundled undici 8.x) offers h2 in TLS ALPN, so HTTPS RPC
// endpoints (api.devnet.solana.com, Helius) get HTTP/2 sessions. During a devnet demo the
// enclave went to 99% CPU / 6.5 GB RSS and stopped answering /health; a sample showed the
// main thread spinning in Http2Session::SendPendingData -> nghttp2_session_mem_send2 ->
// session_after_frame_sent2 / session_is_closing, i.e. writing to a closing HTTP/2 session
// forever. With an `allowH2: false` global dispatcher no HTTP/2 session is opened and the
// full devnet flow runs with the enclave idle afterwards. Node 22's bundled undici (6.x)
// never negotiates h2 from fetch, so this is a no-op in behaviour there.
//
// How: userland undici's setGlobalDispatcher writes both Symbol.for("undici.globalDispatcher.2")
// (read by Node 26's fetch) and Symbol.for("undici.globalDispatcher.1") through its
// Dispatcher1Wrapper (read by Node 22's fetch), so one call covers both runtimes. undici is
// pinned to the major Node 26 bundles.
//
// Call it once at the top of every process entry, before any RPC client sends a request.
// WebSocket subscriptions (@solana/kit uses the `ws` package) are not affected.
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from "undici";

export type Http1Options = Omit<ConstructorParameters<typeof Agent>[0] & object, "allowH2">;

let installed: Agent | undefined;

/** Install an HTTP/1.1-only undici Agent as fetch's global dispatcher. Idempotent: later calls return the same Agent and ignore `opts`. */
export function forceHttp1(opts: Http1Options = {}): Agent {
  if (installed) return installed;
  installed = new Agent({ ...opts, allowH2: false });
  setGlobalDispatcher(installed);
  return installed;
}

/** True when the current global dispatcher is the one forceHttp1 installed. */
export function isHttp1Forced(): boolean {
  return installed !== undefined && getGlobalDispatcher() === installed;
}
