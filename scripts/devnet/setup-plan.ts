// Idempotent setup decisions for devnet (pure; unit-tested). For each account
// the setup would create: does it exist, and if so does it match what we want?
//   credential  SAS, ["credential", admin, "inquest"]: authority + authorized signers
//   schema      SAS, ["schema", credential, "inquest-asset", 1]: credential + layout
//   config      gate, ["config"]: contract §6 (215 bytes)
import { getAddressDecoder, type Address } from "@solana/kit";
import { GATE_PROGRAM_ID, Reader, SAS_PROGRAM_ID, SCHEMA_LAYOUT, SCHEMA_NAME, SCHEMA_VERSION } from "@inquest/publisher";

const addrDec = getAddressDecoder();

export interface ExistingAccount {
  owner: Address | string;
  data: Uint8Array;
}

export type Decision = { action: "create" } | { action: "exists"; notes: string[] } | { action: "differs"; problems: string[] };

// --- SAS credential -----------------------------------------------------------

export interface CredentialAccount {
  authority: Address;
  name: string;
  signers: Address[];
}

/** SAS Credential: u8 discriminator, authority, name (u32-len bytes), signers (u32 count + 32·n). */
export function decodeCredential(data: Uint8Array): CredentialAccount {
  const r = new Reader(data);
  r.u8();
  const authority = addrDec.decode(r.bytes(32));
  const name = r.string();
  const n = r.u32();
  const signers: Address[] = [];
  for (let i = 0; i < n; i++) signers.push(addrDec.decode(r.bytes(32)));
  return { authority, name, signers };
}

export function decideCredential(acc: ExistingAccount | null, want: { authority: Address; publisher: Address }): Decision {
  if (!acc) return { action: "create" };
  if (acc.owner !== SAS_PROGRAM_ID) return { action: "differs", problems: [`owned by ${acc.owner}, not SAS`] };
  let c: CredentialAccount;
  try {
    c = decodeCredential(acc.data);
  } catch (e) {
    return { action: "differs", problems: [`cannot decode the credential: ${(e as Error).message}`] };
  }
  const problems: string[] = [];
  if (c.authority !== want.authority) problems.push(`authority is ${c.authority}, expected admin ${want.authority}`);
  if (!c.signers.includes(want.publisher)) problems.push(`authorized signers [${c.signers.join(", ")}] do not include the publisher ${want.publisher}`);
  if (problems.length) return { action: "differs", problems };
  const extra = c.signers.filter((s) => s !== want.publisher);
  return { action: "exists", notes: extra.length ? [`also authorized: ${extra.join(", ")}`] : [] };
}

// --- SAS schema -----------------------------------------------------------------

export interface SchemaAccount {
  credential: Address;
  name: string;
  layout: number[];
  paused: boolean;
  version: number;
}

/** SAS Schema: u8 disc, credential, name, description, layout, field_names (all u32-len), is_paused u8, version u8. */
export function decodeSchema(data: Uint8Array): SchemaAccount {
  const r = new Reader(data);
  r.u8();
  const credential = addrDec.decode(r.bytes(32));
  const name = r.string();
  r.bytes(r.u32()); // description
  const layout = [...r.bytes(r.u32())];
  r.bytes(r.u32()); // field_names (serialized)
  const paused = r.u8() !== 0;
  const version = r.u8();
  return { credential, name, layout, paused, version };
}

export function decideSchema(acc: ExistingAccount | null, want: { credential: Address }): Decision {
  if (!acc) return { action: "create" };
  if (acc.owner !== SAS_PROGRAM_ID) return { action: "differs", problems: [`owned by ${acc.owner}, not SAS`] };
  let s: SchemaAccount;
  try {
    s = decodeSchema(acc.data);
  } catch (e) {
    return { action: "differs", problems: [`cannot decode the schema: ${(e as Error).message}`] };
  }
  const problems: string[] = [];
  if (s.credential !== want.credential) problems.push(`credential is ${s.credential}, expected ${want.credential}`);
  if (s.name !== SCHEMA_NAME) problems.push(`name is ${JSON.stringify(s.name)}, expected ${SCHEMA_NAME}`);
  if (s.version !== SCHEMA_VERSION) problems.push(`version is ${s.version}, expected ${SCHEMA_VERSION}`);
  if (s.layout.join(",") !== SCHEMA_LAYOUT.join(",")) problems.push(`layout [${s.layout.join(",")}] != [${SCHEMA_LAYOUT.join(",")}]`);
  if (s.paused) problems.push("schema is paused");
  return problems.length ? { action: "differs", problems } : { action: "exists", notes: [] };
}

// --- gate Config (contract §6) -----------------------------------------------------

export const CONFIG_LEN = 215;

export interface ConfigFields {
  version: number;
  admin: Address;
  credential: Address;
  schema: Address;
  expectedSigner: Address;
  maxTier: number;
  requiredBitmap: number;
  maxAgeSecs: bigint;
  enclaveMode: number;
}

export function decodeConfig(b: Uint8Array): ConfigFields {
  if (b.length !== CONFIG_LEN) throw new Error(`config is ${b.length} bytes, expected ${CONFIG_LEN}`);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return {
    version: b[8] as number,
    admin: addrDec.decode(b.subarray(10, 42)),
    credential: addrDec.decode(b.subarray(42, 74)),
    schema: addrDec.decode(b.subarray(74, 106)),
    expectedSigner: addrDec.decode(b.subarray(106, 138)),
    maxTier: b[138] as number,
    requiredBitmap: v.getUint32(139, true),
    maxAgeSecs: v.getBigInt64(143, true),
    enclaveMode: b[151] as number,
  };
}

export type WantConfig = Omit<ConfigFields, "version" | "enclaveMode">;

export type ConfigDecision =
  | { action: "create" }
  | { action: "exists" }
  /** `fixable`: the admin key we hold can fix it with update_config (+ set_enclave_policy). */
  | { action: "differs"; problems: string[]; fixable: boolean; enclaveOn: boolean };

export function decideConfig(acc: ExistingAccount | null, want: WantConfig, gate: Address = GATE_PROGRAM_ID): ConfigDecision {
  if (!acc) return { action: "create" };
  if (acc.owner !== gate) return { action: "differs", problems: [`owned by ${acc.owner}, not the gate ${gate}`], fixable: false, enclaveOn: false };
  let c: ConfigFields;
  try {
    c = decodeConfig(acc.data);
  } catch (e) {
    return { action: "differs", problems: [(e as Error).message], fixable: false, enclaveOn: false };
  }
  const problems: string[] = [];
  const cmp = <K extends keyof WantConfig>(k: K, label: string) => {
    if (c[k] !== want[k]) problems.push(`${label} is ${String(c[k])}, expected ${String(want[k])}`);
  };
  cmp("admin", "admin");
  cmp("credential", "credential");
  cmp("schema", "schema");
  cmp("expectedSigner", "expected_signer");
  cmp("maxTier", "max_tier");
  cmp("requiredBitmap", "required_bitmap");
  cmp("maxAgeSecs", "max_age_secs");
  const enclaveOn = c.enclaveMode !== 0;
  if (enclaveOn) problems.push(`enclave_mode is ${c.enclaveMode}; the devnet demo signs with the publisher key and needs mode 0`);
  if (!problems.length) return { action: "exists" };
  return { action: "differs", problems, fixable: c.admin === want.admin, enclaveOn };
}
