import { describe, expect, it } from "vitest";
import { fetchReport, reportUrl } from "../src/index.js";
import { fixtureReport } from "./fixture.js";

function fakeFetch(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { f, calls };
}

describe("evidence API client", () => {
  it("GETs /packs/{id}/report with x-api-key", async () => {
    const { f, calls } = fakeFetch(200, fixtureReport());
    const r = await fetchReport("pk_fixture", { baseUrl: "http://localhost:8000/", apiKey: "k1", fetch: f });
    expect(r.overall).toBe("PASS");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("http://localhost:8000/packs/pk_fixture/report");
    expect(calls[0]!.init?.method).toBe("GET");
    expect((calls[0]!.init?.headers as Record<string, string>)["x-api-key"]).toBe("k1");
  });

  it("refuses a report for a different pack", async () => {
    const { f } = fakeFetch(200, fixtureReport());
    await expect(fetchReport("pk_other", { baseUrl: "http://localhost:8000/", apiKey: "k1", fetch: f })).rejects.toThrow(/not pk_other/);
  });

  it("keeps a base path", () => {
    expect(reportUrl("https://api.example.test/v1", "p1")).toBe("https://api.example.test/v1/packs/p1/report");
  });

  it.each(["", "../etc", "a/b", "a?b", "x".repeat(129)])("rejects pack id %j", (id) => {
    expect(() => reportUrl("http://localhost:8000", id)).toThrow(/invalid pack id/);
  });

  it("rejects non-http URLs and a missing key", async () => {
    expect(() => reportUrl("file:///etc", "p1")).toThrow(/unsupported/);
    await expect(fetchReport("p1", { baseUrl: "http://localhost:8000", apiKey: "" })).rejects.toThrow(/API key/);
  });

  it("fails on non-2xx", async () => {
    const { f } = fakeFetch(404, { error: "not found" });
    await expect(fetchReport("p1", { baseUrl: "http://localhost:8000", apiKey: "k", fetch: f })).rejects.toThrow(/404/);
  });

  it("refuses an unknown schema_version from the API", async () => {
    const { f } = fakeFetch(200, { ...fixtureReport(), schema_version: "inquest-report-v9" });
    await expect(fetchReport("p1", { baseUrl: "http://localhost:8000", apiKey: "k", fetch: f })).rejects.toThrow(/unknown schema_version/);
  });
});
