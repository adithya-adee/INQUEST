// Write the measured Phala compose with a literal image digest.
//   tsx enclave/scripts/render-compose.ts --image <registry>/inquest-enclave@sha256:<digest> --out <path>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { createHash } from "node:crypto";
import { renderCompose } from "../src/deploy.js";

const { values } = parseArgs({ options: { image: { type: "string" }, out: { type: "string" } }, strict: true });
if (!values.image || !values.out) {
  console.error("usage: render-compose --image <name@sha256:digest> --out <path>");
  process.exit(2);
}
const template = readFileSync(new URL("../docker-compose.yml", import.meta.url), "utf8");
const text = renderCompose(template, values.image);
mkdirSync(dirname(values.out), { recursive: true });
writeFileSync(values.out, text);
console.log(JSON.stringify({ out: values.out, image: values.image, compose_sha256: createHash("sha256").update(text).digest("hex") }));
