/**
 * Cloudflare's edge-provided client address is the only source used to build
 * Express's trusted one-hop proxy chain. Validate it without relying on
 * Node networking helpers in the Worker's request path.
 */
function isValidIpv4(value: string): boolean {
  const parts = value.split(".");
  return (
    parts.length === 4 &&
    parts.every((part) => /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255)
  );
}

export function isValidIpAddress(value: string): boolean {
  if (!value || value.length > 45 || value.includes("%")) return false;

  let address = value;
  if (address.includes(".")) {
    const lastColon = address.lastIndexOf(":");
    if (lastColon === -1) return isValidIpv4(address);

    const embeddedIpv4 = address.slice(lastColon + 1);
    if (!isValidIpv4(embeddedIpv4)) return false;
    address = `${address.slice(0, lastColon + 1)}0:0`;
  }

  if (!address.includes(":")) return false;

  const compression = address.indexOf("::");
  const hasCompression = compression !== -1;
  if (hasCompression && address.indexOf("::", compression + 2) !== -1) return false;

  const leftText = hasCompression ? address.slice(0, compression) : address;
  const rightText = hasCompression ? address.slice(compression + 2) : "";
  const left = leftText ? leftText.split(":") : [];
  const right = rightText ? rightText.split(":") : [];
  const groups = [...left, ...right];

  if (groups.some((group) => !/^[0-9a-fA-F]{1,4}$/.test(group))) return false;
  return hasCompression ? groups.length < 8 : groups.length === 8;
}

/**
 * Never pass through caller-supplied forwarding headers: Cloudflare's edge
 * client IP is the only source used to build the trusted proxy chain.
 */
export function createTrustedApiRequest(request: Request, clientIp: string): Request | null {
  if (!isValidIpAddress(clientIp)) return null;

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
