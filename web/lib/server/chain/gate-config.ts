// The gate's on-chain Config (contract §6, PDA ["config"], 215 bytes): read to decide whether
// require_verified needs the signer's EnclaveRecord (enclave_mode 1, §15) instead of assuming it from
// the environment. The same code then works for a localnet stack and for devnet, whichever mode the
// admin has set.
import "server-only";
import { getAddressDecoder, getAddressEncoder, getProgramDerivedAddress, type Address } from "@solana/kit";
import { configPda, type ChainAccount } from "@inquest/publisher";

export const CONFIG_LEN = 215;
const EXPECTED_SIGNER = 106; // 8 disc + 1 version + 1 bump + 32 admin + 32 credential + 32 schema
const ENCLAVE_MODE = 151;

export interface GatePolicy {
  config: Address;
  expectedSigner: Address;
  /** 0 off, 1 EnclaveRecord required, 2 reserved. */
  enclaveMode: number;
}

export function parseGateConfig(config: Address, data: Uint8Array): GatePolicy {
  if (data.length !== CONFIG_LEN) throw new Error(`gate config ${config} is ${data.length} bytes, expected ${CONFIG_LEN}`);
  return {
    config,
    expectedSigner: getAddressDecoder().decode(data.subarray(EXPECTED_SIGNER, EXPECTED_SIGNER + 32)),
    enclaveMode: data[ENCLAVE_MODE]!,
  };
}

/** null when the config account doesn't exist or isn't the gate's (require_verified will refuse). */
export async function readGatePolicy(getAccount: (a: Address) => Promise<ChainAccount | null>, gate: Address): Promise<GatePolicy | null> {
  const config = await configPda(gate);
  const acc = await getAccount(config);
  if (!acc || acc.owner !== gate) return null;
  return parseGateConfig(config, acc.data);
}

/** PDA(gate, ["enclave", signer]): the EnclaveRecord require_verified's check 3b expects. */
export async function enclaveRecordPda(gate: Address, signer: Address): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({ programAddress: gate, seeds: [new TextEncoder().encode("enclave"), getAddressEncoder().encode(signer)] });
  return pda;
}
