// Render the MEASURED compose for Phala: the image must be a literal
// image@sha256 digest in the compose text (RTMR3 covers the compose hash; the
// sealed env file is not measured, so nothing that selects code may come from it).

export const PLACEHOLDER_DIGEST = "0".repeat(64);
/** `image: <ref>` with an optional trailing `# comment` (kept when rendering). */
const IMAGE_LINE = /^(\s*image:\s*)([^\s#]+)(\s*(?:#.*)?)$/gm;

/**
 * Environment names the measured compose may pass through from the sealed env.
 * Anything else (NODE_OPTIONS, LD_PRELOAD, DSTACK_SIMULATOR_ENDPOINT, …) could
 * change what code runs or what it trusts without changing the measurement.
 */
export const ALLOWED_ENV: ReadonlySet<string> = new Set([
  "EVIDENCE_API_URL",
  "API_KEY",
  "RPC_URL",
  "RPC_WS_URL",
  "SAS_CREDENTIAL",
  "SAS_SCHEMA",
  "GATE_PROGRAM_ID",
  "ENCLAVE_PUBLISH_TOKEN",
]);

/** Every `environment:` block must be a list of bare allow-listed names. */
export function assertEnvironmentAllowed(text: string): string[] {
  if (/^\s*env_file:/m.test(text)) throw new Error("measured compose must not use env_file");
  const lines = text.split("\n");
  const names: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)environment:\s*(.*?)\s*$/.exec(lines[i]!);
    if (!m) continue;
    if (m[2] && !m[2].startsWith("#")) throw new Error("environment must be a block list of names (no inline form)");
    const indent = m[1]!.length;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j]!;
      if (/^\s*(#.*)?$/.test(line)) continue;
      if (line.length - line.trimStart().length <= indent) break;
      const item = /^\s*-\s*([A-Za-z_][A-Za-z0-9_]*)\s*(#.*)?$/.exec(line);
      if (!item) throw new Error(`environment entries must be bare names (no values, no map form): ${line.trim()}`);
      if (!ALLOWED_ENV.has(item[1]!)) throw new Error(`environment name ${item[1]} is not allow-listed`);
      names.push(item[1]!);
    }
  }
  return names;
}
export const DIGEST_REF = /^[a-z0-9][a-z0-9._\-/:]*@sha256:[0-9a-f]{64}$/;

/** Throws unless `text` is a compose that pins its single image by a real digest and interpolates nothing. */
export function assertMeasuredCompose(text: string): string {
  if (text.includes("${") || /\$[A-Za-z_]/.test(text)) {
    throw new Error("compose must not use ${…} interpolation: env is not measured");
  }
  if (/^\s*build:/m.test(text)) throw new Error("measured compose must not contain a build section");
  assertEnvironmentAllowed(text);
  const images = [...text.matchAll(IMAGE_LINE)].map((m) => m[2]!);
  if (images.length !== 1) throw new Error(`expected exactly one image line, found ${images.length}`);
  const ref = images[0]!.replace(/^["']|["']$/g, "");
  if (!DIGEST_REF.test(ref)) throw new Error(`image ${ref} is not pinned as name@sha256:<64 hex>`);
  if (ref.endsWith(PLACEHOLDER_DIGEST)) throw new Error("image digest is still the template placeholder");
  return ref;
}

/** Substitute `imageRef` (name@sha256:<digest>) into the template's image line and validate the result. */
export function renderCompose(template: string, imageRef: string): string {
  if (!DIGEST_REF.test(imageRef)) throw new Error(`--image must be name@sha256:<64 hex>, got ${imageRef}`);
  const lines = [...template.matchAll(IMAGE_LINE)];
  if (lines.length !== 1) throw new Error(`template must have exactly one image line, found ${lines.length}`);
  const out = template.replace(IMAGE_LINE, (_m, pre: string, _ref: string, tail: string) => `${pre}${imageRef}${tail}`);
  assertMeasuredCompose(out);
  return out;
}
