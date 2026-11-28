import type { NextConfig } from "next";

// The workspace packages ship TypeScript source with NodeNext-style ".js" import
// specifiers, so Next has to transpile them and map ".js" back to ".ts".
// Turbopack has no extensionAlias, so dev and build run with --webpack.
const config: NextConfig = {
  devIndicators: false,
  transpilePackages: ["@inquest/core", "@inquest/publisher", "@inquest/cli", "@inquest/evidence-api"],
  webpack(cfg) {
    cfg.resolve.extensionAlias = {
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
    };
    // evidence-api computes its repo root with new URL("../../", import.meta.url). Webpack would
    // treat that as an asset import; keep it a plain runtime URL (server bundle only).
    cfg.module.rules.push({ test: /[\\/]evidence-api[\\/]src[\\/].*\.ts$/, parser: { url: false } });
    return cfg;
  },
};

export default config;
