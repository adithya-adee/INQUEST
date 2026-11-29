import { relative, resolve, sep } from "node:path";
import type { NextConfig } from "next";

// The repo root: next runs from web/ (locally and on Vercel, with Root Directory "web").
const REPO_ROOT = resolve(process.cwd(), "..");

// Files the server reads at run time by a computed path, which file tracing can't see. On Vercel only
// traced files exist in a function, so list them here (paths relative to web/).
const SAMPLES = ["../samples/*.zip"];
const TRACE_INCLUDES: Record<string, string[]> = {
  // Sample packs: listed on the Console, inspected by name, downloadable, and used by Reset demo.
  "/console": SAMPLES,
  "/api/console/inspect": SAMPLES,
  "/api/reset": SAMPLES,
  "/api/samples/*": SAMPLES,
  // Replay re-runs the pipeline, which loads the committed PDF trust list (evidence-api pdfsig.ts).
  "/api/replay": ["../fixtures/trust/roots.pem"],
};

const NAME = "InquestRuntimeModuleUrl";
const EVIDENCE_SRC = /[\\/]evidence-api[\\/]src[\\/].*\.ts$/;

// The few webpack shapes the plugin touches (Next bundles its own webpack and its types).
interface Expr {
  range?: [number, number];
}
interface Parser {
  state: { module?: { resource?: string; addPresentationalDependency(dep: unknown): void } };
  hooks: { expression: { for(name: string): { tap(opts: { name: string; stage: number }, fn: (e: Expr) => true | undefined): void } } };
}
interface Compiler {
  hooks: {
    compilation: {
      tap(name: string, fn: (c: unknown, p: { normalModuleFactory: { hooks: { parser: { for(type: string): { tap(name: string, fn: (p: Parser) => void): void } } } } }) => void): void;
    };
  };
}
type ConstDependencyCtor = new (code: string, range: [number, number]) => unknown;

/**
 * The runtime expression for a module's import.meta.url: its place in the repo, from the server's
 * working directory (web/) at run time. Exported for the test.
 */
export function runtimeModuleUrl(repoRoot: string, resource: string): string {
  const rel = relative(repoRoot, resource).split(sep).join("/");
  return `new URL(${JSON.stringify(`../${rel}`)}, "file://" + process.cwd().replace(/\\\\/g, "/").replace(/^(?!\\/)/, "/").replace(/\\/?$/, "/")).href`;
}

/**
 * evidence-api finds the repo root (and so fixtures/trust/roots.pem and git) with
 * new URL("../../", import.meta.url). Webpack would bake the build machine's path into the server
 * bundle (on Vercel /vercel/path0/..., which doesn't exist in a function), so for those modules
 * import.meta.url is worked out at run time instead (runtimeModuleUrl).
 */
class RuntimeModuleUrl {
  constructor(private readonly ConstDependency: ConstDependencyCtor) {}
  apply(compiler: Compiler) {
    compiler.hooks.compilation.tap(NAME, (_c, { normalModuleFactory }) => {
      const onParser = (parser: Parser) => {
        // A stage below webpack's ImportMetaPlugin, which would otherwise bake in the path first.
        parser.hooks.expression.for("import.meta.url").tap({ name: NAME, stage: -100 }, (expr) => {
          const mod = parser.state.module;
          if (!mod?.resource || !EVIDENCE_SRC.test(mod.resource) || !expr.range) return undefined;
          mod.addPresentationalDependency(new this.ConstDependency(runtimeModuleUrl(REPO_ROOT, mod.resource), expr.range));
          return true;
        });
      };
      for (const type of ["javascript/auto", "javascript/esm"]) normalModuleFactory.hooks.parser.for(type).tap(NAME, onParser);
    });
  }
}

// The workspace packages ship TypeScript source with NodeNext-style ".js" import
// specifiers, so Next has to transpile them and map ".js" back to ".ts".
// Turbopack has no extensionAlias, so dev and build run with --webpack.
const config: NextConfig = {
  devIndicators: false,
  // Trace from the repo root: the server uses the workspace packages, samples/ and fixtures/.
  outputFileTracingRoot: REPO_ROOT,
  outputFileTracingIncludes: TRACE_INCLUDES,
  // v3 moved the screens into labelled spaces; old links keep working.
  async redirects() {
    return [
      { source: "/card/:assetId/audit", destination: "/audit/:assetId", permanent: false },
      { source: "/card/:assetId", destination: "/market/:assetId", permanent: false },
      { source: "/property/:assetId", destination: "/market/:assetId", permanent: false },
    ];
  },
  transpilePackages: ["@inquest/core", "@inquest/publisher", "@inquest/cli", "@inquest/evidence-api"],
  webpack(cfg, { isServer, webpack }) {
    cfg.resolve.extensionAlias = {
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
    };
    // evidence-api computes its repo root with new URL("../../", import.meta.url). Webpack would
    // treat that as an asset import; keep it a plain runtime URL (server bundle only).
    cfg.module.rules.push({ test: EVIDENCE_SRC, parser: { url: false } });
    if (isServer) cfg.plugins.push(new RuntimeModuleUrl(webpack.dependencies.ConstDependency as ConstDependencyCtor));
    return cfg;
  },
};

export default config;
