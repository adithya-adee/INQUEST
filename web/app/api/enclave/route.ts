// "How it's verified" data for the Console: the enclave's public /attestation (signing key, code
// hash, measurement, trust root fingerprint) and whether its EnclaveRecord is on the gate. Only with
// PUBLISH_MODE=enclave; otherwise { enclave: null }.
import { GATE_PROGRAM_ID } from "@inquest/publisher";
import { address } from "@solana/kit";
import { chain } from "@/lib/server/chain";
import { kitRpc } from "@/lib/server/chain/rpc";
import { enclaveRecordPda, readGatePolicy } from "@/lib/server/chain/gate-config";
import { TeeUnavailable, teeView } from "@/lib/server/chain/tee";
import { chainSettings, enclaveSettings, explorerQuery, serverEnv, webConfig } from "@/lib/server/config";
import { handle } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => {
    const env = serverEnv();
    const cfg = webConfig(env);
    if (cfg.publish !== "enclave") return { mode: chain().mode, publish: cfg.publish, enclave: null };
    const s = chainSettings(env);
    const gate = s.gate ? address(s.gate) : GATE_PROGRAM_ID;
    const rpc = kitRpc(s.rpcUrl);
    // The gate's own Config decides: enclave_mode and the signer it expects (read-only).
    const policy = await readGatePolicy((a) => rpc.getAccount(a), gate);
    const record = policy ? await enclaveRecordPda(gate, policy.expectedSigner) : s.enclaveRecord;
    const gatePolicy = policy ? { enclaveMode: policy.enclaveMode, expectedSigner: policy.expectedSigner } : null;
    try {
      const enclave = await teeView(enclaveSettings(env), {
        cluster: s.cluster,
        gate,
        rpc,
        ...(record ? { record } : {}),
        ...(env.ENCLAVE_PUBKEY?.trim() ? { expectedPubkey: env.ENCLAVE_PUBKEY.trim() } : {}),
      });
      return { mode: chain().mode, publish: cfg.publish, enclave, gatePolicy, gateExpectsEnclaveKey: policy ? policy.expectedSigner === enclave.pubkey : null, explorer: explorerQuery(env) };
    } catch (e) {
      if (e instanceof TeeUnavailable) return { mode: chain().mode, publish: cfg.publish, enclave: null, gatePolicy, unavailable: e.message };
      throw e;
    }
  });
}
