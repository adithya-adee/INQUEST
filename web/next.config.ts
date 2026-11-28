import type { NextConfig } from "next";

// The workspace packages ship TypeScript source with NodeNext-style ".js" import
// specifiers, so Next has to transpile them and map ".js" back to ".ts".
// Turbopack has no extensionAlias, so dev and build run with --webpack.
const config: NextConfig = {
  devIndicators: false,
  transpilePackages: ["@inquest/core", "@inquest/publisher", "@inquest/cli"],
  webpack(cfg) {
    cfg.resolve.extensionAlias = {
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
    };
    return cfg;
  },
};

export default config;
