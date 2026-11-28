// /publish: pull the report by pack_id from the evidence API and run the
// publisher's reconcile with the ENCLAVE key as publisher. Same log line as
// `inquest-publish`.
import { address, type Address, type KeyPairSigner } from "@solana/kit";
import {
  createRpcChainClient,
  fetchReport,
  reconcile,
  requireEnv,
  type ApiConfig,
  type ChainClient,
  type PublisherReport,
} from "@inquest/publisher";

export interface PublishLine {
  pack_id: string;
  action: string;
  signatures: string[];
  asset_id?: string;
  attestation?: string;
  error?: string;
}

export type PublishFn = (packId: string) => Promise<PublishLine>;

export interface PublisherDeps {
  signer: KeyPairSigner;
  credential: Address;
  schema: Address;
  gate?: Address | undefined;
  fetchReport: (packId: string) => Promise<PublisherReport>;
  chain: ChainClient;
}

export function makePublisher(d: PublisherDeps): PublishFn {
  // One reconcile at a time: two concurrent publishes for the same asset
  // would race on the same attestation PDA.
  let tail: Promise<unknown> = Promise.resolve();
  return (packId) => {
    const run = async (): Promise<PublishLine> => {
      try {
        const report = await d.fetchReport(packId);
        const res = await reconcile(
          report,
          {
            credential: d.credential,
            schema: d.schema,
            publisher: d.signer.address,
            ...(d.gate ? { gate: d.gate } : {}),
          },
          d.chain,
        );
        return { pack_id: packId, ...res };
      } catch (e) {
        return { pack_id: packId, action: "error", signatures: [], error: (e as Error).message };
      }
    };
    const p = tail.then(run, run);
    tail = p;
    return p;
  };
}

/** Env: EVIDENCE_API_URL, API_KEY, RPC_URL, [RPC_WS_URL], SAS_CREDENTIAL, SAS_SCHEMA, [GATE_PROGRAM_ID]. */
export function publisherFromEnv(signer: KeyPairSigner, env: NodeJS.ProcessEnv = process.env): PublishFn {
  const api: ApiConfig = { baseUrl: requireEnv("EVIDENCE_API_URL", env), apiKey: requireEnv("API_KEY", env) };
  const gate = env.GATE_PROGRAM_ID?.trim();
  return makePublisher({
    signer,
    credential: address(requireEnv("SAS_CREDENTIAL", env)),
    schema: address(requireEnv("SAS_SCHEMA", env)),
    gate: gate ? address(gate) : undefined,
    fetchReport: (id) => fetchReport(id, api),
    chain: createRpcChainClient({
      rpcUrl: requireEnv("RPC_URL", env),
      wsUrl: env.RPC_WS_URL?.trim() || undefined,
      payer: signer,
    }),
  });
}
