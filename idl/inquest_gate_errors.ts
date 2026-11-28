
export const InquestGateErrorCode = {
  AttestationMissing: 6000,
  WrongAddress: 6001,
  UntrustedIssuer: 6002,
  Expired: 6003,
  Stale: 6004,
  AssetMismatch: 6005,
  ChecksNotPassed: 6006,
  Unauthorized: 6007,
  MalformedAttestation: 6008,
  InvalidAssetId: 6009,
  InvalidConfig: 6010,
  QuorumMismatch: 6011,
  EnclaveNotRegistered: 6012,
  EnclaveMeasurementMismatch: 6013,
  EnclaveExpired: 6014,
  InvalidEnclave: 6015
};

export type InquestGateErrorName = keyof typeof InquestGateErrorCode;
