// Replay pack: re-run the pipeline on the current pack's files with its pack_secret (from the state
// store: this process's memory, or the enclave's GET /packs/{id}/bundle; server-side only) and compare field by field with what is attested on chain. Uses evidence-api's
// replay(); the attestation comes from the chain adapter in simulated mode and from
// evidence-api's DevnetSource (main's, from #4) in chain mode, fed the web's own chain settings
// (it reads any RPC, so localnet works too).
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isValidAssetId } from "@inquest/publisher";
import { realGit } from "@inquest/evidence-api/src/config";
import { DevnetSource } from "@inquest/evidence-api/src/replay/devnet";
import { replay } from "@inquest/evidence-api/src/replay/replay";
import { SourceError, type AttestationSource } from "@inquest/evidence-api/src/replay/source";
import { chain } from "@/lib/server/chain";
import { chainSettings, webConfig } from "@/lib/server/config";
import { gitProbe } from "@/lib/server/git";
import { BadRequest, handle, jsonBody, str } from "@/lib/server/http";
import { store } from "@/lib/server/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Fetches the pack, re-runs the pipeline and reads the attestation; Vercel Hobby allows 300 s.
export const maxDuration = 60;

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
    if (!isValidAssetId(assetId)) throw new BadRequest(`invalid asset ID ${assetId}`);
    const current = await store(webConfig()).current(assetId);
    if (!current) throw new BadRequest("Inspect a pack for this asset in the Console first; replay needs one.");
    const mode = chain().mode;
    // replay() reads a pack folder: write the pack's files to a private temp folder, removed after.
    const dir = await mkdtemp(join(tmpdir(), "inquest-replay-"));
    try {
      for (const [name, bytes] of current.files) await writeFile(join(dir, name), bytes);
      const result = await replay({
        packDir: dir,
        secret: Buffer.from(current.packSecret, "hex"),
        assetId,
        source: mode === "simulated" ? simulatedSource : chainSource(),
        git: gitProbe(realGit),
      });
      return { mode, packId: current.packId, ...result };
    } catch (e) {
      if (e instanceof SourceError) return { mode, packId: current.packId, unavailable: e.message };
      throw e;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
