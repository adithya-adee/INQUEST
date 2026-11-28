// Render the MEASURED compose for Phala: the image must be a literal
// image@sha256 digest in the compose text (RTMR3 covers the compose hash; the
// sealed env file is not measured, so nothing that selects code may come from it).

export const PLACEHOLDER_DIGEST = "0".repeat(64);
const IMAGE_LINE = /^(\s*image:\s*)(\S+)\s*$/gm;
export const DIGEST_REF = /^[a-z0-9][a-z0-9._\-/:]*@sha256:[0-9a-f]{64}$/;

/** Throws unless `text` is a compose that pins its single image by a real digest and interpolates nothing. */
export function assertMeasuredCompose(text: string): string {
  if (text.includes("${") || /\$[A-Za-z_]/.test(text)) {
    throw new Error("compose must not use ${…} interpolation: env is not measured");
  }
  if (/^\s*build:/m.test(text)) throw new Error("measured compose must not contain a build section");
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
  const out = template.replace(IMAGE_LINE, (_m, pre: string) => `${pre}${imageRef}`);
  assertMeasuredCompose(out);
  return out;
}
