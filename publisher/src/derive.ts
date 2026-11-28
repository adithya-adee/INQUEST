// Address derivation chain (contract §3):
//   asset_id -SHA-256+tag-> asset_hash -PDA(GATE)-> asset_pda -PDA(SAS, cred, schema)-> attestation
// Imported by path, like core.ts: core's index pulls in modules outside the strict tsconfig.
import { assetHash as coreAssetHash } from "../../packages/core/src/hash.js";
import { getAddressEncoder, getProgramDerivedAddress, type Address } from "@solana/kit";
import {
  ASSET_ID_RE,
  ASSET_SEED,
  CONFIG_SEED,
  CREDENTIAL_NAME,
  GATE_PROGRAM_ID,
  SAS_ATTESTATION_SEED,
  SAS_CREDENTIAL_SEED,
  SAS_PROGRAM_ID,
  SAS_SCHEMA_SEED,
  SCHEMA_NAME,
  SCHEMA_VERSION,
} from "./constants.js";
import { toHex } from "./bytes.js";

const addr = getAddressEncoder();

export class InvalidAssetIdError extends Error {
  constructor(id: string) {
    super(`invalid asset_id ${JSON.stringify(id)}: must match ${ASSET_ID_RE}`);
    this.name = "InvalidAssetIdError";
  }
}

export function isValidAssetId(id: string): boolean {
  return ASSET_ID_RE.test(id);
}

export function assertAssetId(id: string): void {
  if (!isValidAssetId(id)) throw new InvalidAssetIdError(id);
}

/** SHA-256("inquest:asset:v1" || utf8(asset_id)), from packages/core (single implementation). */
export function assetHash(assetId: string): Uint8Array {
  assertAssetId(assetId);
  return new Uint8Array(coreAssetHash(assetId));
}

export async function assetPda(assetId: string, gate: Address = GATE_PROGRAM_ID): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: gate,
    seeds: [ASSET_SEED, assetHash(assetId)],
  });
  return pda;
}

export async function configPda(gate: Address = GATE_PROGRAM_ID): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({ programAddress: gate, seeds: [CONFIG_SEED] });
  return pda;
}

export async function credentialAddress(admin: Address): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: SAS_PROGRAM_ID,
    seeds: [SAS_CREDENTIAL_SEED, addr.encode(admin), CREDENTIAL_NAME],
  });
  return pda;
}

export async function schemaAddress(credential: Address): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: SAS_PROGRAM_ID,
    seeds: [SAS_SCHEMA_SEED, addr.encode(credential), SCHEMA_NAME, Uint8Array.of(SCHEMA_VERSION)],
  });
  return pda;
}

export async function attestationAddress(
  credential: Address,
  schema: Address,
  nonce: Address,
): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: SAS_PROGRAM_ID,
    seeds: [SAS_ATTESTATION_SEED, addr.encode(credential), addr.encode(schema), addr.encode(nonce)],
  });
  return pda;
}

export interface Derivation {
  asset_id: string;
  asset_hash_hex: string;
  asset_pda: Address;
  credential: Address;
  schema: Address;
  attestation: Address;
}

/** Full chain from asset_id and the credential authority (admin). */
export async function deriveAll(
  assetId: string,
  admin: Address,
  gate: Address = GATE_PROGRAM_ID,
): Promise<Derivation> {
  const credential = await credentialAddress(admin);
  return deriveWith(assetId, credential, await schemaAddress(credential), gate);
}

/** Chain from asset_id given known credential + schema addresses (e.g. from .env). */
export async function deriveWith(
  assetId: string,
  credential: Address,
  schema: Address,
  gate: Address = GATE_PROGRAM_ID,
): Promise<Derivation> {
  const asset_pda = await assetPda(assetId, gate);
  return {
    asset_id: assetId,
    asset_hash_hex: toHex(assetHash(assetId)),
    asset_pda,
    credential,
    schema,
    attestation: await attestationAddress(credential, schema, asset_pda),
  };
}
