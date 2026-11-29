// Every process entry must force HTTP/1.1 before it can create an RPC client (see src/http1.ts).
// Static check: in each entry the first statement after the imports is `forceHttp1();`.
// A new file under */src/bin/, scripts/ or enclave/scripts/ fails here until it either does
// that or is added to EXEMPT with the reason it never fetches.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

const EXEMPT: Record<string, string> = {
  "scripts/devnet-enclave.ts": "spawns the enclave (which forces HTTP/1.1 itself); no fetch of its own",
  "scripts/local-down.ts": "stops local processes; no network",
  "enclave/scripts/appkeys.ts": "generates app keys offline",
  "enclave/scripts/capture-fixture.ts": "reads a local dstack socket; no fetch",
  "enclave/scripts/render-compose.ts": "renders a compose file offline",
};

function tsFiles(dir: string): string[] {
  const abs = join(ROOT, dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => `${dir}/${f}`);
}

function discoverEntries(): string[] {
  const bins = readdirSync(ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith(".") && d.name !== "node_modules")
    .flatMap((d) => tsFiles(`${d.name}/src/bin`));
  return [...bins, ...tsFiles("scripts"), ...tsFiles("enclave/scripts")].sort();
}

/** The first top-level statement after the import block, or undefined. Only `//` comments are expected before it. */
function firstStatementAfterImports(src: string): string | undefined {
  const lines = src.split("\n");
  let inImport = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (inImport) {
      if (line.endsWith(";")) inImport = false;
      continue;
    }
    if (line === "" || line.startsWith("//")) continue;
    if (/^import\b/.test(line)) {
      if (!line.endsWith(";")) inImport = true;
      continue;
    }
    return line;
  }
  return undefined;
}

function importsForceHttp1(src: string): boolean {
  return /import \{ forceHttp1 \} from "(@inquest\/publisher\/http1|(\.\.\/)+(publisher\/src\/)?http1\.js)";/.test(src);
}

describe("process entries force HTTP/1.1 first", () => {
  const entries = discoverEntries();

  it("finds the known entries", () => {
    for (const f of [
      "cli/src/bin/cli.ts",
      "enclave/src/bin/enclave.ts",
      "publisher/src/bin/publish.ts",
      "scripts/devnet.ts",
      "scripts/local-up.ts",
      "scripts/local-demo.ts",
      "scripts/setup-sas.ts",
      "enclave/scripts/verify-enclave.ts",
    ]) {
      expect(entries).toContain(f);
    }
  });

  for (const f of entries.filter((e) => !(e in EXEMPT))) {
    it(`${f} calls forceHttp1() before anything else`, () => {
      const src = readFileSync(join(ROOT, f), "utf8");
      expect(importsForceHttp1(src), "imports forceHttp1").toBe(true);
      expect(firstStatementAfterImports(src)).toBe("forceHttp1();");
    });
  }

  it("every EXEMPT entry still exists and does not create an RPC client or fetch", () => {
    for (const f of Object.keys(EXEMPT)) {
      expect(entries).toContain(f);
      const src = readFileSync(join(ROOT, f), "utf8");
      expect(src).not.toMatch(/createSolanaRpc|createRpcChainClient|publisherFromEnv|\bfetch\(/);
    }
  });

  it("evidence-api's replay CLI forces HTTP/1.1 before main() when run directly", () => {
    const src = readFileSync(join(ROOT, "evidence-api/src/cli.ts"), "utf8");
    expect(importsForceHttp1(src)).toBe(true);
    expect(src).toMatch(/import\.meta\.url === [^\n]*\{\n(\s*\/\/[^\n]*\n)*\s*forceHttp1\(\);\n\s*process\.exitCode = await main\(/);
  });

  it("the web server forces HTTP/1.1 in instrumentation register() for the nodejs runtime", () => {
    const src = readFileSync(join(ROOT, "web/instrumentation.ts"), "utf8");
    expect(src).toMatch(/export async function register\(\)/);
    expect(src).toMatch(/NEXT_RUNTIME === "nodejs"[\s\S]*import\("@inquest\/publisher\/http1"\)[\s\S]*forceHttp1\(\);/);
  });
});

describe("firstStatementAfterImports", () => {
  it("passes when forceHttp1() follows a multi-line import block", () => {
    const src = '// hi\nimport {\n  a,\n  b,\n} from "x";\nimport { forceHttp1 } from "@inquest/publisher/http1";\n\nforceHttp1();\nconst rpc = 1;\n';
    expect(firstStatementAfterImports(src)).toBe("forceHttp1();");
    expect(importsForceHttp1(src)).toBe(true);
  });

  it("fails when something runs before forceHttp1()", () => {
    const src = 'import { forceHttp1 } from "@inquest/publisher/http1";\nconst rpc = createSolanaRpc(url);\nforceHttp1();\n';
    expect(firstStatementAfterImports(src)).toBe("const rpc = createSolanaRpc(url);");
  });

  it("fails when forceHttp1 is never imported", () => {
    expect(importsForceHttp1('import { x } from "y";\nforceHttp1();\n')).toBe(false);
  });
});
