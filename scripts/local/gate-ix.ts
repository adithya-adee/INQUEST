// Gate admin instructions + Verified event decoding, driven by the committed IDL
// (idl/inquest_gate.json): discriminators, account order/roles and arg types all
// come from it, so a drifted IDL fails loudly instead of sending wrong bytes.
// Layouts: docs/contract/onchain-v1.md §7 (init_config) and §15 (enclave).
import { readFileSync } from "node:fs";
import {
  AccountRole,
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
} from "@solana/kit";
import { GATE_PROGRAM_ID, Reader, SYSTEM_PROGRAM_ID, concatBytes, i64, toHex, u32, u8, utf8 } from "@inquest/publisher";
import { PATHS } from "./paths.js";
import { programDataPda } from "./upgradeable.js";

type IdlType = string | { array: [string, number] };

interface IdlAccount {
  name: string;
  writable?: boolean;
  signer?: boolean;
}

interface IdlInstruction {
  name: string;
  discriminator: number[];
  accounts: IdlAccount[];
  args: { name: string; type: IdlType }[];
}

export interface GateIdl {
  address: string;
  instructions: IdlInstruction[];
  events: { name: string; discriminator: number[] }[];
  types: { name: string; type: { kind: string; fields: { name: string; type: IdlType }[] } }[];
  errors: { code: number; name: string }[];
}

let cached: GateIdl | undefined;
export function loadGateIdl(path: string = PATHS.idl): GateIdl {
  if (path === PATHS.idl && cached) return cached;
  const idl = JSON.parse(readFileSync(path, "utf8")) as GateIdl;
  if (path === PATHS.idl) cached = idl;
  return idl;
}

const addrEnc = getAddressEncoder();

export type ArgValue = Address | number | bigint | string | Uint8Array;

/** Borsh-encode one value of an IDL type (the subset the gate uses). */
export function encodeIdlValue(type: IdlType, v: ArgValue, name = "arg"): Uint8Array {
  if (typeof type === "object") {
    const [inner, len] = type.array;
    if (inner !== "u8" || !(v instanceof Uint8Array)) throw new Error(`${name}: unsupported array type`);
    if (v.length !== len) throw new Error(`${name}: expected ${len} bytes, got ${v.length}`);
    return v;
  }
  switch (type) {
    case "pubkey":
      return new Uint8Array(addrEnc.encode(v as Address));
    case "u8":
      return u8(v as number);
    case "u32":
      return u32(v as number);
    case "i64":
      return i64(BigInt(v as number | bigint));
    case "string": {
      const b = utf8(v as string);
      return concatBytes([u32(b.length), b]);
    }
    default:
      throw new Error(`${name}: unsupported IDL type ${type}`);
  }
}

function roleOf(a: IdlAccount): AccountRole {
  if (a.signer) return a.writable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER;
  return a.writable ? AccountRole.WRITABLE : AccountRole.READONLY;
}

/** Build any gate instruction by IDL name. `accounts` keys are IDL account names. */
export function gateIx(
  name: string,
  accounts: Record<string, Address>,
  args: Record<string, ArgValue>,
  opts: { gate?: Address; idl?: GateIdl; remaining?: { address: Address; role: AccountRole }[] } = {},
): Instruction {
  const idl = opts.idl ?? loadGateIdl();
  const ix = idl.instructions.find((i) => i.name === name);
  if (!ix) throw new Error(`instruction ${name} not in the gate IDL`);
  const metas = ix.accounts.map((a) => {
    const address = accounts[a.name];
    if (!address) throw new Error(`${name}: missing account ${a.name}`);
    return { address, role: roleOf(a) };
  });
  const extra = Object.keys(accounts).filter((k) => !ix.accounts.some((a) => a.name === k));
  if (extra.length) throw new Error(`${name}: unknown accounts ${extra.join(", ")}`);
  const data = concatBytes([
    Uint8Array.from(ix.discriminator),
    ...ix.args.map((a) => {
      const v = args[a.name];
      if (v === undefined) throw new Error(`${name}: missing arg ${a.name}`);
      return encodeIdlValue(a.type, v, `${name}.${a.name}`);
    }),
  ]);
  return {
    programAddress: opts.gate ?? GATE_PROGRAM_ID,
    accounts: [...metas, ...(opts.remaining ?? [])],
    data,
  };
}

export const SYSTEM_PROGRAM: Address = SYSTEM_PROGRAM_ID;
export const ENCLAVE_SEED = "enclave";
export const ENCLAVE_MODE_OFF = 0;
export const ENCLAVE_MODE_RECORD = 1;

export async function enclavePda(pubkey: Address, gate: Address = GATE_PROGRAM_ID): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({ programAddress: gate, seeds: [ENCLAVE_SEED, addrEnc.encode(pubkey)] });
  return pda;
}

export interface InitConfigArgs {
  admin: Address;
  config: Address;
  credential: Address;
  schema: Address;
  expectedSigner: Address;
  maxTier: number;
  requiredBitmap: number;
  maxAgeSecs: bigint;
  gate?: Address;
}

/**
 * init_config. Only the gate's upgrade authority may send it (§7): it also passes
 * the gate Program account and its ProgramData PDA, whose upgrade authority must be `admin`.
 */
export async function initConfigIx(p: InitConfigArgs): Promise<Instruction> {
  const gate = p.gate ?? GATE_PROGRAM_ID;
  return gateIx(
    "init_config",
    { admin: p.admin, config: p.config, program: gate, program_data: await programDataPda(gate), system_program: SYSTEM_PROGRAM },
    {
      credential: p.credential,
      schema: p.schema,
      expected_signer: p.expectedSigner,
      max_tier: p.maxTier,
      required_bitmap: p.requiredBitmap,
      max_age_secs: p.maxAgeSecs,
    },
    p.gate ? { gate: p.gate } : {},
  );
}

export function registerEnclaveIx(p: {
  admin: Address;
  config: Address;
  enclave: Address;
  pubkey: Address;
  platform: number;
  measurement: Uint8Array;
  docHash: Uint8Array;
  expiresAt: bigint;
  gate?: Address;
}): Instruction {
  return gateIx(
    "register_enclave",
    { admin: p.admin, config: p.config, enclave: p.enclave, system_program: SYSTEM_PROGRAM },
    { pubkey: p.pubkey, platform: p.platform, measurement: p.measurement, doc_hash: p.docHash, expires_at: p.expiresAt },
    p.gate ? { gate: p.gate } : {},
  );
}

export function setEnclavePolicyIx(p: {
  admin: Address;
  config: Address;
  mode: number;
  measurement: Uint8Array;
  gate?: Address;
}): Instruction {
  return gateIx(
    "set_enclave_policy",
    { admin: p.admin, config: p.config },
    { mode: p.mode, measurement: p.measurement },
    p.gate ? { gate: p.gate } : {},
  );
}

/** require_verified, plus the signer's EnclaveRecord as remaining_accounts[0] in enclave mode 1. */
export function requireVerifiedWithEnclaveIx(p: {
  assetId: string;
  config: Address;
  attestation: Address;
  enclaveRecord?: Address;
  gate?: Address;
}): Instruction {
  return gateIx(
    "require_verified",
    { config: p.config, attestation: p.attestation },
    { asset_id: p.assetId },
    {
      ...(p.gate ? { gate: p.gate } : {}),
      ...(p.enclaveRecord ? { remaining: [{ address: p.enclaveRecord, role: AccountRole.READONLY }] } : {}),
    },
  );
}

export interface VerifiedEvent {
  asset_hash: string;
  attestation: Address;
  tier: number;
  checks_bitmap: number;
  nav_total_minor: bigint;
  nav_currency: string;
  as_of: bigint;
  expiry: bigint;
  evidence_root: string;
  inputs_hash: string;
}

/** Decode the borsh body of a `Verified` event (discriminator already checked). */
export function decodeVerifiedEvent(bytes: Uint8Array, idl: GateIdl = loadGateIdl()): VerifiedEvent {
  const disc = idl.events.find((e) => e.name === "Verified")?.discriminator;
  if (!disc) throw new Error("Verified event not in the gate IDL");
  const r = new Reader(bytes);
  if (toHex(r.bytes(8)) !== toHex(disc)) throw new Error("not a Verified event");
  const a = getAddressDecoder();
  const ev: VerifiedEvent = {
    asset_hash: toHex(r.bytes(32)),
    attestation: a.decode(r.bytes(32)),
    tier: r.u8(),
    checks_bitmap: r.u32(),
    nav_total_minor: r.u64(),
    nav_currency: r.string(),
    as_of: r.i64(),
    expiry: r.i64(),
    evidence_root: toHex(r.bytes(32)),
    inputs_hash: toHex(r.bytes(32)),
  };
  // No r.end(): the event is APPEND-ONLY (events.rs), so newer fields may follow.
  return ev;
}

/** Find and decode the Verified event in a transaction's log messages ("Program data: <b64>"). */
export function findVerifiedEvent(logs: readonly string[], idl: GateIdl = loadGateIdl()): VerifiedEvent | undefined {
  const disc = idl.events.find((e) => e.name === "Verified")?.discriminator;
  if (!disc) return undefined;
  const want = toHex(disc);
  for (const line of logs) {
    const m = /^Program data: (.+)$/.exec(line);
    if (!m) continue;
    const bytes = new Uint8Array(Buffer.from(m[1] as string, "base64"));
    if (bytes.length >= 8 && toHex(bytes.subarray(0, 8)) === want) return decodeVerifiedEvent(bytes, idl);
  }
  return undefined;
}

export function gateErrorFromIdl(code: number, idl: GateIdl = loadGateIdl()): string | undefined {
  return idl.errors.find((e) => e.code === code)?.name;
}

/** revoke_enclave: closes the signer's EnclaveRecord, rent back to the admin (contract §15). */
export function revokeEnclaveIx(p: { admin: Address; config: Address; enclave: Address; pubkey: Address; gate?: Address }): Instruction {
  return gateIx("revoke_enclave", { admin: p.admin, config: p.config, enclave: p.enclave }, { pubkey: p.pubkey }, p.gate ? { gate: p.gate } : {});
}
