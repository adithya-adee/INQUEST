// Enclave publish (PUBLISH_MODE=enclave): POST {ENCLAVE_URL}/publish {pack_id} with the bearer token.
// The enclave pulls the report for that pack itself and signs with its own key, so this server
// never holds PUBLISHER_KEYPAIR. Server-only: the token never reaches the browser.
import "server-only";
import type { PublishAction } from "@/lib/shared/chain-types";
import type { EnclaveSettings } from "../config";

/** The enclave's reply: the same log line as `inquest-publish`. */
export interface EnclavePublishLine {
  pack_id: string;
  action: string;
  signatures: string[];
  asset_id?: string;
  attestation?: string;
  error?: string;
}

export interface EnclavePublished {
  assetId: string;
  action: PublishAction;
  attestation: string;
  signatures: string[];
}

export class EnclavePublishError extends Error {}

const ACTIONS: readonly PublishAction[] = ["create", "refresh", "revoke", "noop", "unchanged"];

/** Publishing waits for on-chain confirmation inside the enclave; allow for that, but not forever. */
export const ENCLAVE_PUBLISH_TIMEOUT_MS = 120_000;

export async function enclavePublish(
  settings: EnclaveSettings,
  packId: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs = ENCLAVE_PUBLISH_TIMEOUT_MS,
): Promise<EnclavePublished> {
  const url = `${settings.url}/publish`;
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${settings.token}` },
      body: JSON.stringify({ pack_id: packId }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new EnclavePublishError(`The enclave at ${settings.url} didn't answer (${(e as Error).message}). Is it running?`);
  }
  const body = (await res.json().catch(() => null)) as (Partial<EnclavePublishLine> & { error?: string }) | null;
  if (res.status === 401) throw new EnclavePublishError("The enclave refused ENCLAVE_PUBLISH_TOKEN (401).");
  if (!res.ok) {
    throw new EnclavePublishError(`Enclave publish failed (${res.status}): ${body?.error ?? res.statusText}`);
  }
  if (!body || body.pack_id !== packId) {
    throw new EnclavePublishError(`The enclave answered for pack ${String(body?.pack_id)}, not ${packId}.`);
  }
  const action = body.action as PublishAction;
  if (!ACTIONS.includes(action) || !body.asset_id || !body.attestation || !Array.isArray(body.signatures)) {
    throw new EnclavePublishError(`Unexpected enclave reply: ${JSON.stringify(body)}`);
  }
  return { assetId: body.asset_id, action, attestation: body.attestation, signatures: body.signatures };
}
