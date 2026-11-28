// Replay tests (plan §6.1 "Replay"), against the local attestation source.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GitProbe } from "../src/config.js";
import { loadPackDir } from "../src/ingest.js";
import { runPipeline } from "../src/pipeline.js";
import { main, type CliDeps } from "../src/cli.js";
import type { ReplayResult } from "../src/replay/replay.js";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const ASSET = "INQ-IN-2026-0001";
const HEAD = "5e2b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b";
const SECRET = "ab".repeat(32);
const pack = (v: string) => `fixtures/packs/${v}`;
const git = (head: string | null = HEAD, dirty: string[] | null = []): GitProbe => ({ head: () => head, dirty: () => dirty });

let tmp: string;
let cleanReport: string; // report of the clean pack, SECRET, code HEAD
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "inquest-replay-"));
  const { report } = runPipeline(await loadPackDir(join(REPO, pack("clean"))), {
    packId: "pk_attested", packSecret: Buffer.from(SECRET, "hex"), codeHash: HEAD,
  });
  cleanReport = join(tmp, "clean-report.json");
  await writeFile(cleanReport, JSON.stringify(report, null, 2));
});
afterAll(() => rm(tmp, { recursive: true, force: true }));

async function cli(args: string[], probe = git()) {
  let out = "", err = "";
  const deps: CliDeps = { git: probe, out: (s) => (out += s), err: (s) => (err += s), cwd: REPO };
  const code = await main(args, deps);
  return { code, out, err };
}
const replayArgs = (o: { pack?: string; secret?: string; asset?: string; report?: string } = {}) => [
  "replay", "--pack", o.pack ?? pack("clean"), "--secret", o.secret ?? SECRET, "--asset", o.asset ?? ASSET,
  "--source", "local", "--report", o.report ?? cleanReport, "--json",
];
const mismatched = (r: ReplayResult) => r.fields.filter((f) => !f.match).map((f) => f.field);

describe("replay against a local report", () => {
  it("clean pack vs its own report: every field matches, exit 0", async () => {
    const { code, out } = await cli(replayArgs());
    const r: ReplayResult = JSON.parse(out);
    expect(r.fields.map((f) => f.field)).toEqual(
      ["asset_id", "inputs_hash", "evidence_root", "overall", "tier", "nav_total_minor", "code_hash"]);
    expect(mismatched(r)).toEqual([]);
    expect(r.ok).toBe(true);
    expect(code).toBe(0);
  });

  it("tampered pack vs the clean report: inputs_hash mismatch, exit 1", async () => {
    const { code, out } = await cli(replayArgs({ pack: pack("tampered_owner") }));
    const r: ReplayResult = JSON.parse(out);
    expect(mismatched(r)).toContain("inputs_hash");
    expect(mismatched(r)).toContain("overall"); // C02 now fails
    expect(r.ok).toBe(false);
    expect(code).toBe(1);
  });

  it("wrong secret: evidence_root mismatch only, exit 1", async () => {
    const { code, out } = await cli(replayArgs({ secret: "cd".repeat(32) }));
    expect(mismatched(JSON.parse(out))).toEqual(["evidence_root"]);
    expect(code).toBe(1);
  });

  it("code_hash mismatch is reported with the checkout command, nothing is checked out", async () => {
    const other = "1111111111111111111111111111111111111111";
    const json = await cli(replayArgs(), git(other));
    const r: ReplayResult = JSON.parse(json.out);
    expect(mismatched(r)).toEqual(["code_hash"]);
    expect(r.fields.at(-1)).toMatchObject({ attested: HEAD, local: other });
    expect(r.checkout).toBe(`git checkout ${HEAD} && pnpm install`);
    expect(json.code).toBe(1);

    const text = await cli(replayArgs().filter((a) => a !== "--json"), git(other));
    expect(text.out).toContain(`git checkout ${HEAD} && pnpm install`);
    expect(text.out).toContain("nothing was checked out");
    expect(text.out).toMatch(/RESULT: MISMATCH \(code_hash\)/);
  });

  it("an abbreviated attested code_hash matches the full HEAD", async () => {
    const { report } = runPipeline(await loadPackDir(join(REPO, pack("clean"))), {
      packId: "pk_x", packSecret: Buffer.from(SECRET, "hex"), codeHash: HEAD.slice(0, 7),
    });
    const f = join(tmp, "short.json");
    await writeFile(f, JSON.stringify(report));
    expect((await cli(replayArgs({ report: f }))).code).toBe(0);
  });

  it("uncommitted changes to report code count as a code_hash mismatch", async () => {
    const { code, out } = await cli(replayArgs(), git(HEAD, [" M evidence-api/src/checks.ts"]));
    const r: ReplayResult = JSON.parse(out);
    expect(mismatched(r)).toEqual(["code_hash"]);
    expect(r.fields.at(-1)?.note).toContain("evidence-api/src/checks.ts");
    expect(r.checkout).toBeUndefined();
    expect(code).toBe(1);
  });

  it("git unavailable: code_hash cannot be confirmed, so it is a mismatch", async () => {
    const { code, out } = await cli(replayArgs(), git(null, null));
    expect(mismatched(JSON.parse(out))).toEqual(["code_hash"]);
    expect(code).toBe(1);
  });

  it("pack_id is not compared (it is per-upload)", async () => {
    const { report } = runPipeline(await loadPackDir(join(REPO, pack("clean"))), {
      packId: "pk_someone_else", packSecret: Buffer.from(SECRET, "hex"), codeHash: HEAD,
    });
    const f = join(tmp, "other-pack-id.json");
    await writeFile(f, JSON.stringify(report));
    expect((await cli(replayArgs({ report: f }))).code).toBe(0);
  });

  it("a different --asset is an asset_id mismatch", async () => {
    const { code, out } = await cli(replayArgs({ asset: "INQ-IN-2026-9999" }));
    expect(mismatched(JSON.parse(out))).toEqual(["asset_id"]);
    expect(code).toBe(1);
  });

  it("the committed report_pass.json fixture fully matches at its own code_hash", async () => {
    // The fixture names the commit that generated it, so a clone checked out there
    // matches on every field. (HEAD moves on, so the checkout is simulated here.)
    const fixture = JSON.parse(await readFile(join(REPO, "fixtures/report_pass.json"), "utf8"));
    expect(fixture.code_hash).toMatch(/^[0-9a-f]{40}$/);
    const { code, out } = await cli(replayArgs({ secret: "07".repeat(32), report: "fixtures/report_pass.json" }), git(fixture.code_hash));
    expect(mismatched(JSON.parse(out))).toEqual([]);
    expect(code).toBe(0);
  });
});

describe("could not replay: exit 2", () => {
  it.each([
    ["no command", []],
    ["unknown command", ["verify"]],
    ["missing --secret", ["replay", "--pack", pack("clean"), "--asset", ASSET]],
    ["secret not 32 bytes", replayArgs({ secret: "abcd" })],
    ["unknown source", [...replayArgs().slice(0, 7), "--source", "ipfs"]],
    ["local without --report", ["replay", "--pack", pack("clean"), "--secret", SECRET, "--asset", ASSET, "--source", "local"]],
    ["unknown flag", [...replayArgs(), "--force"]],
  ])("%s", async (_, args) => {
    const { code, err } = await cli(args as string[]);
    expect(code).toBe(2);
    expect(err).toContain("Usage: inquest replay");
  });

  it("report file missing", async () => {
    const { code, err } = await cli(replayArgs({ report: "nope.json" }));
    expect(code).toBe(2);
    expect(err).toContain("cannot read report");
  });

  it("report file is not an inquest report", async () => {
    const f = join(tmp, "bad.json");
    await writeFile(f, JSON.stringify({ hello: "world" }));
    const { code, err } = await cli(replayArgs({ report: f }));
    expect(code).toBe(2);
    expect(err).toContain("not an inquest-report-v1");
  });

  it("pack folder missing", async () => {
    expect((await cli(replayArgs({ pack: "fixtures/packs/nope" }))).code).toBe(2);
  });

  it("devnet (the default source) without its env is a clear configuration error", async () => {
    let out = "", err = "";
    const code = await main(["replay", "--pack", pack("clean"), "--secret", SECRET, "--asset", ASSET], {
      git: git(), out: (x) => (out += x), err: (x) => (err += x), cwd: REPO,
      devnet: { env: {}, getAccountInfo: async () => { throw new Error("no network in tests"); } },
    });
    expect(code).toBe(2);
    expect(err).toMatch(/devnet source needs RPC_URL, SAS_CREDENTIAL, SAS_SCHEMA/);
    expect(out).toBe("");
  });

  it("--help exits 0", async () => {
    const { code, out } = await cli(["--help"]);
    expect(code).toBe(0);
    expect(out).toContain("Usage: inquest replay");
  });
});

describe("as a process", () => {
  it("exits 1 on a tampered pack, with text output", () => {
    const r = spawnSync(process.execPath, ["--import", "tsx", "evidence-api/src/cli.ts",
      ...replayArgs({ pack: pack("tampered_owner") }).filter((a) => a !== "--json")], { cwd: REPO, env: { ...process.env, INIT_CWD: REPO }, encoding: "utf8", timeout: 30_000 });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/inputs_hash\s+MISMATCH/);
  }, 40_000);
});
