// Gate policy the local stack configures with init_config (contract §6/§7).
// max_tier 3: a clean pack is tier 3 since C01 is excluded from tier (freeze v2).
export const GATE_POLICY = {
  maxTier: 3,
  requiredBitmap: 127, // C01..C07 all required
  maxAgeSecs: 90n * 24n * 3600n,
} as const;
