import { isIP } from "node:net";

/**
 * Express trusts one proxy hop in the Worker runtime. Never pass through
 * caller-supplied forwarding headers: Cloudflare's edge-provided client IP
 * is the only source used to build the trusted proxy chain.
 */
export function createTrustedApiRequest(request: Request, clientIp: string): Request | null {
  if (!clientIp || isIP(clientIp) === 0) return null;

  const url = new URL(request.url);
  const headers = new Headers(request.headers);

  for (const name of [
    "forwarded",
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-forwarded-port",
    "x-real-ip",
  ]) {
    headers.delete(name);
  }

  headers.set("cf-connecting-ip", clientIp);
  headers.set("x-forwarded-for", clientIp);
  headers.set("x-forwarded-host", url.host);
  headers.set("x-forwarded-proto", url.protocol.slice(0, -1));

  return new Request(request, { headers });
}
