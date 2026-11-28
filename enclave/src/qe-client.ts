// Client for the local Quoting Service. On Phala Cloud there is none: dstack
// returns a quote already signed by the hardware QE.
import { fromHex, toHex } from "@inquest/publisher";
import { joinUrl } from "./url.js";

export interface QuoteSigner {
  /** Raw dstack quote in, complete signed quote out. */
  sign(rawQuote: Uint8Array): Promise<Uint8Array>;
}

export const DEFAULT_QE_URL = "http://127.0.0.1:8091";
export const DEFAULT_QE_TIMEOUT_MS = 10_000;

export function httpQuoteSigner(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = DEFAULT_QE_TIMEOUT_MS,
): QuoteSigner {
  return {
    async sign(rawQuote) {
      const where = `quoting service ${baseUrl}`;
      let res: Response;
      let text: string;
      try {
        res = await fetchImpl(joinUrl(baseUrl, "/quote"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ quote_hex: toHex(rawQuote) }),
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
        text = await res.text();
      } catch (e) {
        const err = e as Error;
        const timedOut = err.name === "TimeoutError" || err.name === "AbortError";
        throw new Error(`${where} ${timedOut ? `timed out after ${timeoutMs} ms` : `unreachable: ${err.message}`}`, { cause: e });
      }
      // Read text first so a non-JSON error page still yields a useful message.
      let body: { quote_hex?: unknown; error?: unknown } | undefined;
      try {
        body = JSON.parse(text) as typeof body;
      } catch {
        body = undefined;
      }
      if (!res.ok || typeof body?.quote_hex !== "string") {
        const reason = typeof body?.error === "string" ? body.error : body ? "no quote_hex in response" : `non-JSON body: ${text.slice(0, 120)}`;
        throw new Error(`${where} returned ${res.status}: ${reason}`);
      }
      return fromHex(body.quote_hex);
    },
  };
}

/**
 * ENCLAVE_QE_URL selects the local Quoting Service; "none" disables it. With the
 * dstack simulator (DSTACK_SIMULATOR_ENDPOINT set) it defaults to 127.0.0.1:8091.
 */
export function qeUrlFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const v = env.ENCLAVE_QE_URL?.trim();
  if (v === "none") return undefined;
  if (v) return v;
  return env.DSTACK_SIMULATOR_ENDPOINT ? DEFAULT_QE_URL : undefined;
}
