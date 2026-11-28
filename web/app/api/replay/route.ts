// Replay pack: re-run the pipeline on the current pack's files with its pack_secret (both held
// server-side) and compare field by field with what is attested on chain. Uses evidence-api's
// replay(); the attestation comes from the chain adapter in simulated mode and from
// evidence-api's DevnetSource (main's, from #4) in chain mode, fed the web's own chain settings
// (it reads any RPC, so localnet works too).
import { resolve } from "node:path";
import { realGit } from "@inquest/evidence-api/src/config";
import { DevnetSource } from "@inquest/evidence-api/src/replay/devnet";
import { replay } from "@inquest/evidence-api/src/replay/replay";
import { SourceError, type AttestationSource } from "@inquest/evidence-api/src/replay/source";
import { assetById } from "@/lib/shared/catalog";
import { chain } from "@/lib/server/chain";
import { chainSettings, webConfig } from "@/lib/server/config";
import { packDirPath } from "@/lib/server/evidence";
import { BadRequest, handle, jsonBody, str } from "@/lib/server/http";
import { packs } from "@/lib/server/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The simulated chain as a replay source: the same attested fields, read from the adapter. */
const simulatedSource: AttestationSource = {
  description: "simulated chain",
  async fetch(assetId) {
    const v = await chain().getAttestation(assetId);
    if (!v) throw new SourceError(`no attestation for ${assetId} on the simulated chain (never published, or revoked)`);
    return {
      asset_id: v.assetId,
      overall: v.overall,
      tier: v.tier,
      nav_total_minor: BigInt(v.navTotalMinor),
      inputs_hash: v.inputsHash,
      evidence_root: v.evidenceRoot,
      code_hash: v.codeHash,
    };
  },
};

/** evidence-api's DevnetSource, reading the same RPC, credential and schema as the chain adapter. */
function chainSource(): AttestationSource {
  const s = chainSettings();
  return new DevnetSource({
    env: { NODE_ENV: process.env.NODE_ENV, RPC_URL: s.rpcUrl, SAS_CREDENTIAL: s.credential, SAS_SCHEMA: s.schema },
  });
}

export async function POST(req: Request) {
  return handle(async () => {
    const assetId = str(await jsonBody(req), "assetId");
    if (!assetById(assetId)) throw new BadRequest(`unknown asset ${assetId}`);
    const current = packs().get(assetId);
    if (!current) throw new BadRequest("Inspect the card first; replay needs a pack.");
    if (!current.dir) throw new BadRequest("Replay needs the pack's files on disk, and uploaded packs aren't kept. Use a listed pack.");
    const cfg = webConfig();
    const mode = chain().mode;
    try {
      const result = await replay({
        packDir: resolve(packDirPath(cfg, current.dir)),
        secret: Buffer.from(current.packSecret, "hex"),
        assetId,
        source: mode === "simulated" ? simulatedSource : chainSource(),
        git: realGit,
      });
      return { mode, packId: current.packId, ...result };
    } catch (e) {
      if (e instanceof SourceError) return { mode, packId: current.packId, unavailable: e.message };
      throw e;
    }
  });
}
