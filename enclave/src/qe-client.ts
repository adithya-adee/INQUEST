// Client for the local Quoting Service. On Phala Cloud there is none: dstack
// returns a quote already signed by the hardware QE.
import { fromHex, toHex } from "@inquest/publisher";
import { joinUrl } from "./url.js";

export interface QuoteSigner {
  /** Raw dstack quote in, complete signed quote out. */
  sign(rawQuote: Uint8Array): Promise<Uint8Array>;
}

export const DEFAULT_QE_URL = "http://127.0.0.1:8091";

export function httpQuoteSigner(baseUrl: string, fetchImpl: typeof fetch = fetch): QuoteSigner {
  return {
    async sign(rawQuote) {
      const res = await fetchImpl(joinUrl(baseUrl, "/quote"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ quote_hex: toHex(rawQuote) }),
        redirect: "error",
      });
      const body = (await res.json()) as { quote_hex?: string; error?: string };
      if (!res.ok || typeof body.quote_hex !== "string") {
        throw new Error(`quoting service ${baseUrl} returned ${res.status}: ${body.error ?? "no quote"}`);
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
