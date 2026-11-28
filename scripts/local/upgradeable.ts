// BPF upgradeable loader (loader-v3) accounts, as far as init_config needs them.
// init_config only accepts the gate's upgrade authority (contract §7): the
// instruction passes the gate Program account and its ProgramData PDA, and the
// signer must equal ProgramData.upgrade_authority_address.
//   Program      u32 tag = 2 | programdata_address (32)
//   ProgramData  u32 tag = 3 | slot u64 | Option<Pubkey> (u8 tag + 32) | ELF
import { address, getAddressDecoder, getAddressEncoder, getProgramDerivedAddress, type Address } from "@solana/kit";
import { GATE_PROGRAM_ID } from "@inquest/publisher";

export const BPF_LOADER_UPGRADEABLE_ID: Address = address("BPFLoaderUpgradeab1e11111111111111111111111");

const TAG_PROGRAM = 2;
const TAG_PROGRAM_DATA = 3;
/** Byte offset of the Option<Pubkey> upgrade authority inside a ProgramData account. */
export const PROGRAM_DATA_AUTHORITY_OFFSET = 12;
export const PROGRAM_DATA_METADATA_LEN = 45;

const addrEnc = getAddressEncoder();
const addrDec = getAddressDecoder();

/** ProgramData PDA of an upgradeable program: seeds [program_id] under the upgradeable loader. */
export async function programDataPda(program: Address = GATE_PROGRAM_ID): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({ programAddress: BPF_LOADER_UPGRADEABLE_ID, seeds: [addrEnc.encode(program)] });
  return pda;
}

const tag = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, true);

/** programdata_address of an upgradeable Program account. */
export function decodeProgramAccount(data: Uint8Array): Address {
  if (data.length < 36 || tag(data) !== TAG_PROGRAM) throw new Error("not an upgradeable Program account");
  return addrDec.decode(data.subarray(4, 36));
}

/** Upgrade authority of a ProgramData account; null = final (not upgradeable). */
export function decodeUpgradeAuthority(data: Uint8Array): Address | null {
  if (data.length < PROGRAM_DATA_METADATA_LEN || tag(data) !== TAG_PROGRAM_DATA) throw new Error("not a ProgramData account");
  const opt = data[PROGRAM_DATA_AUTHORITY_OFFSET];
  if (opt === 0) return null;
  if (opt !== 1) throw new Error("bad upgrade authority option tag");
  return addrDec.decode(data.subarray(PROGRAM_DATA_AUTHORITY_OFFSET + 1, PROGRAM_DATA_METADATA_LEN));
}

export interface LoaderAccount {
  owner: Address | string;
  data: Uint8Array;
}

/**
 * Can `admin` run init_config on `gate`? Returns the problems (empty = yes).
 * `program` / `programData` are the on-chain accounts (null = missing).
 */
export async function checkUpgradeAuthority(
  program: LoaderAccount | null,
  programData: LoaderAccount | null,
  admin: Address,
  gate: Address = GATE_PROGRAM_ID,
): Promise<string[]> {
  if (!program) return [`gate ${gate} is not deployed`];
  if (program.owner !== BPF_LOADER_UPGRADEABLE_ID) {
    return [`gate ${gate} is owned by ${program.owner}, not the upgradeable loader; deploy it with \`solana program deploy\` (without --final) so init_config can check its upgrade authority`];
  }
  let pdAddr: Address;
  try {
    pdAddr = decodeProgramAccount(program.data);
  } catch (e) {
    return [`gate ${gate}: ${(e as Error).message}`];
  }
  const want = await programDataPda(gate);
  if (pdAddr !== want) return [`gate ${gate} points at ProgramData ${pdAddr}, expected ${want}`];
  if (!programData || programData.owner !== BPF_LOADER_UPGRADEABLE_ID) return [`gate ProgramData ${want} is missing or not owned by the upgradeable loader`];
  let authority: Address | null;
  try {
    authority = decodeUpgradeAuthority(programData.data);
  } catch (e) {
    return [`gate ProgramData ${want}: ${(e as Error).message}`];
  }
  if (authority === null) {
    return [`gate ${gate} was deployed --final (no upgrade authority), so init_config can never succeed; redeploy it upgradeable with ADMIN_KEYPAIR as the upgrade authority`];
  }
  if (authority !== admin) {
    return [
      `gate upgrade authority is ${authority}, but ADMIN_KEYPAIR is ${admin}: init_config only accepts the upgrade authority. ` +
        `Run devnet:setup with the key that deployed the gate (ADMIN_KEYPAIR = deployer), or transfer the authority first: ` +
        `solana program set-upgrade-authority ${gate} --upgrade-authority <CURRENT-AUTHORITY.json> --new-upgrade-authority <ADMIN_KEYPAIR path> --url devnet`,
    ];
  }
  return [];
}
