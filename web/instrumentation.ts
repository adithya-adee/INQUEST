// Runs once per Next.js server instance, before it handles requests.
// The server routes read Solana RPC with fetch; on Node 26 that fetch negotiates HTTP/2 and can
// spin at 100% CPU on a closing session, so force HTTP/1.1 first (see publisher/src/http1.ts).
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { forceHttp1 } = await import("@inquest/publisher/http1");
    forceHttp1();
  }
}
