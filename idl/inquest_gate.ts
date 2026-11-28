/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/inquest_gate.json`.
 */
export type InquestGate = {
  "address": "J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG",
  "metadata": {
    "name": "inquestGate",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "INQUEST gate: require_verified(asset_id) over SAS attestations"
  },
  "instructions": [
    {
      "name": "initConfig",
      "discriminator": [
        23,
        235,
        115,
        232,
        168,
        96,
        1,
        231
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "program",
          "address": "J2hZUuq6xYuzWw7sWVXC9AZRXRxJNMMULUnsQa8jGtVG"
        },
        {
          "name": "programData"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "credential",
          "type": "pubkey"
        },
        {
          "name": "schema",
          "type": "pubkey"
        },
        {
          "name": "expectedSigner",
          "type": "pubkey"
        },
        {
          "name": "maxTier",
          "type": "u8"
        },
        {
          "name": "requiredBitmap",
          "type": "u32"
        },
        {
          "name": "maxAgeSecs",
          "type": "i64"
        }
      ]
    },
    {
      "name": "registerEnclave",
      "docs": [
        "Admin: record a TEE signing key whose hardware attestation document",
        "(SHA-256 = `doc_hash`) was verified off-chain. Doc §15."
      ],
      "discriminator": [
        212,
        174,
        251,
        235,
        52,
        145,
        141,
        168
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "enclave",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  110,
                  99,
                  108,
                  97,
                  118,
                  101
                ]
              },
              {
                "kind": "arg",
                "path": "pubkey"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "pubkey",
          "type": "pubkey"
        },
        {
          "name": "platform",
          "type": "u8"
        },
        {
          "name": "measurement",
          "type": {
            "array": [
              "u8",
              48
            ]
          }
        },
        {
          "name": "docHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "expiresAt",
          "type": "i64"
        }
      ]
    },
    {
      "name": "requireVerified",
      "docs": [
        "Read-only check that `attestation` is a trusted, fresh PASS for",
        "`asset_id`. Fails with a named GateError otherwise."
      ],
      "discriminator": [
        125,
        36,
        43,
        119,
        230,
        69,
        115,
        200
      ],
      "accounts": [
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "attestation",
          "docs": [
            "layout), in the order fixed by docs/contract/onchain-v1.md §7."
          ]
        }
      ],
      "args": [
        {
          "name": "assetId",
          "type": "string"
        }
      ]
    },
    {
      "name": "revokeEnclave",
      "docs": [
        "Admin: close the EnclaveRecord for `pubkey` (rent to admin)."
      ],
      "discriminator": [
        159,
        107,
        51,
        105,
        40,
        186,
        104,
        20
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "enclave",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  110,
                  99,
                  108,
                  97,
                  118,
                  101
                ]
              },
              {
                "kind": "arg",
                "path": "pubkey"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "pubkey",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "setEnclavePolicy",
      "docs": [
        "Admin: set enclave mode (0 off, 1 EnclaveRecord required) and the",
        "measurement records must carry."
      ],
      "discriminator": [
        186,
        70,
        112,
        221,
        29,
        126,
        83,
        9
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "mode",
          "type": "u8"
        },
        {
          "name": "measurement",
          "type": {
            "array": [
              "u8",
              48
            ]
          }
        }
      ]
    },
    {
      "name": "updateConfig",
      "discriminator": [
        29,
        158,
        252,
        191,
        10,
        83,
        219,
        99
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "credential",
          "type": "pubkey"
        },
        {
          "name": "schema",
          "type": "pubkey"
        },
        {
          "name": "expectedSigner",
          "type": "pubkey"
        },
        {
          "name": "maxTier",
          "type": "u8"
        },
        {
          "name": "requiredBitmap",
          "type": "u32"
        },
        {
          "name": "maxAgeSecs",
          "type": "i64"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "config",
      "discriminator": [
        155,
        12,
        170,
        224,
        30,
        250,
        204,
        130
      ]
    },
    {
      "name": "enclaveRecord",
      "discriminator": [
        170,
        16,
        6,
        207,
        140,
        110,
        211,
        198
      ]
    }
  ],
  "events": [
    {
      "name": "enclaveRegistered",
      "discriminator": [
        139,
        187,
        11,
        241,
        61,
        63,
        139,
        142
      ]
    },
    {
      "name": "verified",
      "discriminator": [
        102,
        108,
        247,
        112,
        212,
        132,
        41,
        71
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "attestationMissing",
      "msg": "Attestation account is missing, closed, or not owned by SAS"
    },
    {
      "code": 6001,
      "name": "wrongAddress",
      "msg": "Attestation address does not match the requested asset"
    },
    {
      "code": 6002,
      "name": "untrustedIssuer",
      "msg": "Attestation credential, schema, or signer is not trusted by config"
    },
    {
      "code": 6003,
      "name": "expired",
      "msg": "Attestation has expired"
    },
    {
      "code": 6004,
      "name": "stale",
      "msg": "Attestation as_of is older than max_age_secs"
    },
    {
      "code": 6005,
      "name": "assetMismatch",
      "msg": "Attestation asset_id does not match the requested asset"
    },
    {
      "code": 6006,
      "name": "checksNotPassed",
      "msg": "Verdict is not PASS, tier is too weak, or required checks are missing"
    },
    {
      "code": 6007,
      "name": "unauthorized",
      "msg": "Signer is not the config admin"
    },
    {
      "code": 6008,
      "name": "malformedAttestation",
      "msg": "Attestation bytes do not match the inquest-asset v1 layout"
    },
    {
      "code": 6009,
      "name": "invalidAssetId",
      "msg": "asset_id must be 1-64 bytes of [A-Z0-9-], starting and ending with [A-Z0-9]"
    },
    {
      "code": 6010,
      "name": "invalidConfig",
      "msg": "Config values are out of range"
    },
    {
      "code": 6011,
      "name": "quorumMismatch",
      "msg": "Quorum attestations disagree"
    },
    {
      "code": 6012,
      "name": "enclaveNotRegistered",
      "msg": "Enclave mode: signer has no valid gate EnclaveRecord"
    },
    {
      "code": 6013,
      "name": "enclaveMeasurementMismatch",
      "msg": "Enclave mode: EnclaveRecord measurement does not match config"
    },
    {
      "code": 6014,
      "name": "enclaveExpired",
      "msg": "Enclave mode: EnclaveRecord has expired"
    },
    {
      "code": 6015,
      "name": "invalidEnclave",
      "msg": "Enclave platform, measurement, expiry, or mode is invalid"
    }
  ],
  "types": [
    {
      "name": "config",
      "docs": [
        "Gate policy. PDA [\"config\"]. Written by init_config, changed only by",
        "`admin` via update_config / set_enclave_policy. Field order is frozen (v1);",
        "add new fields by consuming `reserved`, and bump `version`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "version",
            "docs": [
              "Layout version (CONFIG_VERSION)."
            ],
            "type": "u8"
          },
          {
            "name": "bump",
            "docs": [
              "Canonical bump of the config PDA."
            ],
            "type": "u8"
          },
          {
            "name": "admin",
            "docs": [
              "Only key allowed to call update_config."
            ],
            "type": "pubkey"
          },
          {
            "name": "credential",
            "docs": [
              "Trusted SAS credential."
            ],
            "type": "pubkey"
          },
          {
            "name": "schema",
            "docs": [
              "Trusted SAS schema (\"inquest-asset\" v1 under `credential`)."
            ],
            "type": "pubkey"
          },
          {
            "name": "expectedSigner",
            "docs": [
              "Attestation `signer` must equal this key (publisher; later: enclave key)."
            ],
            "type": "pubkey"
          },
          {
            "name": "maxTier",
            "docs": [
              "Weakest tier accepted (1 strongest .. 4 weakest)."
            ],
            "type": "u8"
          },
          {
            "name": "requiredBitmap",
            "docs": [
              "Bits that must be set in checks_bitmap (bit n-1 = check Cn)."
            ],
            "type": "u32"
          },
          {
            "name": "maxAgeSecs",
            "docs": [
              "Maximum age of `as_of` in seconds."
            ],
            "type": "i64"
          },
          {
            "name": "enclaveMode",
            "docs": [
              "0 = off, 1 = signer needs a gate EnclaveRecord, 2 = reserved (SCC)."
            ],
            "type": "u8"
          },
          {
            "name": "enclaveMeasurement",
            "docs": [
              "Measurement the signer's EnclaveRecord must carry when mode = 1."
            ],
            "type": {
              "array": [
                "u8",
                48
              ]
            }
          },
          {
            "name": "reserved",
            "docs": [
              "Room for Level 2 (second credential + signer) without a realloc."
            ],
            "type": {
              "array": [
                "u8",
                15
              ]
            }
          }
        ]
      }
    },
    {
      "name": "enclaveRecord",
      "docs": [
        "A TEE-generated signing key whose hardware attestation was verified",
        "off-chain. PDA [\"enclave\", pubkey]. Created by register_enclave, closed",
        "by revoke_enclave. Field meanings mirror SCC AttestedSignerAccountV2."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "version",
            "docs": [
              "Layout version (ENCLAVE_RECORD_VERSION)."
            ],
            "type": "u8"
          },
          {
            "name": "bump",
            "docs": [
              "Canonical bump of the record PDA."
            ],
            "type": "u8"
          },
          {
            "name": "pubkey",
            "docs": [
              "Enclave signing key (= attestation signer)."
            ],
            "type": "pubkey"
          },
          {
            "name": "platform",
            "docs": [
              "TEE platform: 1 AMD SEV-SNP, 2 AWS Nitro, 3 GCP, 5 Intel TDX."
            ],
            "type": "u8"
          },
          {
            "name": "measurement",
            "docs": [
              "SHA-384 launch measurement / PCR0."
            ],
            "type": {
              "array": [
                "u8",
                48
              ]
            }
          },
          {
            "name": "docHash",
            "docs": [
              "SHA-256 of the raw hardware attestation document (verify off-chain)."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "registeredAt",
            "docs": [
              "Unix seconds at registration."
            ],
            "type": "i64"
          },
          {
            "name": "expiresAt",
            "docs": [
              "Unix seconds; the record is rejected from this instant on."
            ],
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "enclaveRegistered",
      "docs": [
        "Emitted by register_enclave. APPEND-ONLY field order."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pubkey",
            "type": "pubkey"
          },
          {
            "name": "platform",
            "type": "u8"
          },
          {
            "name": "measurement",
            "type": {
              "array": [
                "u8",
                48
              ]
            }
          },
          {
            "name": "docHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "expiresAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "verified",
      "docs": [
        "Emitted by require_verified on success. APPEND-ONLY field order."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "assetHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "attestation",
            "type": "pubkey"
          },
          {
            "name": "tier",
            "type": "u8"
          },
          {
            "name": "checksBitmap",
            "type": "u32"
          },
          {
            "name": "navTotalMinor",
            "type": "u64"
          },
          {
            "name": "navCurrency",
            "type": "string"
          },
          {
            "name": "asOf",
            "type": "i64"
          },
          {
            "name": "expiry",
            "type": "i64"
          },
          {
            "name": "evidenceRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "inputsHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    }
  ],
  "constants": [
    {
      "name": "assetHashDomain",
      "docs": [
        "Domain tag prepended to asset_id before hashing:",
        "asset_hash = SHA-256(ASSET_HASH_DOMAIN || utf8(asset_id))"
      ],
      "type": "bytes",
      "value": "[105, 110, 113, 117, 101, 115, 116, 58, 97, 115, 115, 101, 116, 58, 118, 49]"
    },
    {
      "name": "assetSeed",
      "docs": [
        "Asset key PDA (used as the SAS attestation nonce): [\"asset\", asset_hash]"
      ],
      "type": "bytes",
      "value": "[97, 115, 115, 101, 116]"
    },
    {
      "name": "configSeed",
      "docs": [
        "Config PDA: [\"config\"]"
      ],
      "type": "bytes",
      "value": "[99, 111, 110, 102, 105, 103]"
    },
    {
      "name": "configVersion",
      "docs": [
        "Layout version stored in Config.version."
      ],
      "type": "u8",
      "value": "1"
    },
    {
      "name": "credentialName",
      "docs": [
        "INQUEST credential and schema names."
      ],
      "type": "bytes",
      "value": "[105, 110, 113, 117, 101, 115, 116]"
    },
    {
      "name": "enclaveMeasurementLen",
      "docs": [
        "Measurement size: SHA-384 launch digest (SEV-SNP) / PCR0 (Nitro)."
      ],
      "type": "u8",
      "value": "48"
    },
    {
      "name": "enclaveModeOff",
      "docs": [
        "Config.enclave_mode: attestation signer is not checked against a record."
      ],
      "type": "u8",
      "value": "0"
    },
    {
      "name": "enclaveModeRecord",
      "docs": [
        "Config.enclave_mode: signer must have a live gate EnclaveRecord."
      ],
      "type": "u8",
      "value": "1"
    },
    {
      "name": "enclaveModeScc",
      "docs": [
        "Config.enclave_mode: reserved for SCC AttestedSignerAccountV2 (not accepted yet)."
      ],
      "type": "u8",
      "value": "2"
    },
    {
      "name": "enclaveRecordVersion",
      "docs": [
        "Layout version stored in EnclaveRecord.version."
      ],
      "type": "u8",
      "value": "1"
    },
    {
      "name": "enclaveSeed",
      "docs": [
        "EnclaveRecord PDA: [\"enclave\", enclave_pubkey]"
      ],
      "type": "bytes",
      "value": "[101, 110, 99, 108, 97, 118, 101]"
    },
    {
      "name": "maxAssetIdLen",
      "docs": [
        "asset_id rules: 1..=64 bytes of [A-Z0-9-]."
      ],
      "type": "u8",
      "value": "64"
    },
    {
      "name": "maxFutureSkewSecs",
      "docs": [
        "Maximum seconds `as_of` may lie in the future (clock skew allowance)."
      ],
      "type": "i64",
      "value": "300"
    },
    {
      "name": "overallFail",
      "type": "u8",
      "value": "2"
    },
    {
      "name": "overallPass",
      "type": "u8",
      "value": "1"
    },
    {
      "name": "overallReview",
      "type": "u8",
      "value": "3"
    },
    {
      "name": "platformAmdSevSnp",
      "docs": [
        "EnclaveRecord.platform tags (SCC enclave_type values)."
      ],
      "type": "u8",
      "value": "1"
    },
    {
      "name": "platformAwsNitro",
      "type": "u8",
      "value": "2"
    },
    {
      "name": "platformGcp",
      "type": "u8",
      "value": "3"
    },
    {
      "name": "platformIntelTdx",
      "type": "u8",
      "value": "5"
    },
    {
      "name": "sasAttestationDiscriminator",
      "docs": [
        "SAS account discriminator for Attestation accounts (first byte)."
      ],
      "type": "u8",
      "value": "2"
    },
    {
      "name": "sasAttestationSeed",
      "docs": [
        "SAS attestation PDA: [\"attestation\", credential, schema, nonce]"
      ],
      "type": "bytes",
      "value": "[97, 116, 116, 101, 115, 116, 97, 116, 105, 111, 110]"
    },
    {
      "name": "sasCredentialSeed",
      "docs": [
        "SAS credential PDA: [\"credential\", authority, name]"
      ],
      "type": "bytes",
      "value": "[99, 114, 101, 100, 101, 110, 116, 105, 97, 108]"
    },
    {
      "name": "sasSchemaSeed",
      "docs": [
        "SAS schema PDA: [\"schema\", credential, name, version_u8]"
      ],
      "type": "bytes",
      "value": "[115, 99, 104, 101, 109, 97]"
    },
    {
      "name": "schemaDescription",
      "docs": [
        "SAS schema description; part of the immutable CreateSchema bytes."
      ],
      "type": "bytes",
      "value": "[73, 78, 81, 85, 69, 83, 84, 32, 118, 101, 114, 105, 102, 105, 101, 100, 32, 97, 115, 115, 101, 116, 58, 32, 118, 101, 114, 100, 105, 99, 116, 44, 32, 78, 65, 86, 44, 32, 101, 118, 105, 100, 101, 110, 99, 101, 32, 114, 111, 111, 116, 44, 32, 105, 110, 112, 117, 116, 32, 97, 110, 100, 32, 99, 111, 100, 101, 32, 104, 97, 115, 104, 101, 115]"
    },
    {
      "name": "schemaLayout",
      "docs": [
        "SAS layout type codes for schema \"inquest-asset\" v1, in field order:",
        "U8, U8, U32, U64, I64, VecU8, VecU8, String, String, String, String"
      ],
      "type": {
        "array": [
          "u8",
          11
        ]
      },
      "value": "[0, 0, 2, 3, 8, 13, 13, 12, 12, 12, 12]"
    },
    {
      "name": "schemaName",
      "type": "bytes",
      "value": "[105, 110, 113, 117, 101, 115, 116, 45, 97, 115, 115, 101, 116]"
    },
    {
      "name": "schemaVersion",
      "type": "u8",
      "value": "1"
    },
    {
      "name": "tierStrongest",
      "docs": [
        "Tier 1 is strongest, 4 is weakest."
      ],
      "type": "u8",
      "value": "1"
    },
    {
      "name": "tierWeakest",
      "type": "u8",
      "value": "4"
    }
  ]
};
