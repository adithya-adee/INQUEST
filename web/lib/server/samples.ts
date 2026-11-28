// Sample evidence packs: the committed zips in samples/ (see samples/README.md). Only file names that
// parse as a known asset's sample are listed or served, so a request can never name a path.
import "server-only";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { sampleInfo, sortSamples, type SampleInfo } from "@/lib/shared/catalog";
import type { WebConfig } from "./config";
import { BadRequest } from "./http";

const dir = (cfg: WebConfig) => join(cfg.repoRoot, "samples");

export async function listSamples(cfg: WebConfig): Promise<SampleInfo[]> {
  const names = await readdir(dir(cfg)).catch(() => [] as string[]);
  return sortSamples(names.map(sampleInfo).filter((s): s is SampleInfo => s !== null));
}

/** The zip's bytes, for a name from listSamples. Anything else is a 400. */
export async function readSample(cfg: WebConfig, file: string): Promise<Buffer> {
  const known = (await listSamples(cfg)).some((s) => s.file === file);
  if (!known) throw new BadRequest(`There's no sample called ${file}. Pick one from the list.`);
  return readFile(join(dir(cfg), file));
}
