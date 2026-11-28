// The "server" side for tests: the evidence service's own pipeline and packages/core's
// proof builder, loaded by path at runtime (tests only; src/ never imports them).
import { fileURLToPath } from "node:url";
import type { EvidenceProof } from "../src/proof.js";

export const REPO = fileURLToPath(new URL("../../", import.meta.url));

interface Tree {
  root: Uint8Array;
  records: { record_id: string }[];
}
interface CoreMerkle {
  proofFor(tree: Tree, recordId: string): EvidenceProof & { root: string };
}
interface Pipeline {
  runPipeline(pack: unknown, opts: { packId: string; packSecret: Buffer; codeHash: string }): { tree: Tree; report: { evidence_root: string } };
}
interface Ingest {
  loadPackDir(dir: string): Promise<unknown>;
}

const load = async <T>(rel: string): Promise<T> => (await import(/* @vite-ignore */ `${REPO}${rel}`)) as T;

let cached: Promise<{ tree: Tree; core: CoreMerkle; root: string }> | undefined;

/** Same inputs as evidence-api/scripts/make-reports.ts used for fixtures/report_pass.json. */
function cleanPackTree() {
  cached ??= (async () => {
    const [{ loadPackDir }, { runPipeline }, core] = await Promise.all([
      load<Ingest>("evidence-api/src/ingest.ts"),
      load<Pipeline>("evidence-api/src/pipeline.ts"),
      load<CoreMerkle>("packages/core/src/merkle.ts"),
    ]);
    const pack = await loadPackDir(`${REPO}fixtures/packs/clean`);
    const { tree, report } = runPipeline(pack, { packId: "pk_fixture", packSecret: Buffer.alloc(32, 7), codeHash: "0".repeat(40) });
    return { tree, core, root: report.evidence_root };
  })();
  return cached;
}

export async function realProof(recordId: string): Promise<{ proof: EvidenceProof & { root: string }; root: string; recordIds: string[] }> {
  const { tree, core, root } = await cleanPackTree();
  return { proof: core.proofFor(tree, recordId), root, recordIds: tree.records.map((r) => r.record_id) };
}
