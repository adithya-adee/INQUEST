// Browser-side calls to this app's own routes. Every failure becomes a sentence the UI can show.
export type ApiResult<T> = { ok: true; data: T } | { ok: false; message: string };

export async function call<T>(url: string, init: RequestInit = {}): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, init);
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) return { ok: false, message: body.message ?? `Request failed (${res.status}).` };
    return { ok: true, data: body as T };
  } catch {
    return { ok: false, message: "The web server didn't answer. Check that it's running, then try again." };
  }
}

export const postJson = <T,>(url: string, body: unknown) =>
  call<T>(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
