// Local adapter: the attestation is a report JSON on disk (e.g. from GET /packs/:id/report,
// or fixtures/report_pass.json). Usable now, before the devnet adapter exists.
import { readFile } from "node:fs/promises";
import { Report } from "@inquest/core";
import { SourceError, type Attestation, type AttestationSource } from "./source.js";

export class LocalReportSource implements AttestationSource {
  readonly description: string;

  constructor(private readonly file: string) {
    this.description = `local:${file}`;
  }

  async fetch(): Promise<Attestation> {
    let raw: string;
    try {
      raw = await readFile(this.file, "utf8");
    } catch (e) {
      throw new SourceError(`cannot read report ${this.file}: ${(e as Error).message}`);
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new SourceError(`report ${this.file} is not valid JSON`);
    }
    const r = Report.safeParse(json);
    if (!r.success) {
      throw new SourceError(`report ${this.file} is not an inquest-report-v1: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    }
    const rep = r.data;
    // asset_id is returned as found; replay compares it with --asset and the pack.
    return {
      asset_id: rep.asset_id,
      overall: rep.overall,
      tier: rep.tier,
      nav_total_minor: BigInt(rep.nav.total_minor),
      inputs_hash: rep.inputs_hash,
      evidence_root: rep.evidence_root,
      code_hash: rep.code_hash,
    };
  }
}
