/**
 * Base-URL predicates: loopback-only for local providers, https (optionally
 * host- and path-pinned) for hosted ones.
 */

const allowedLocalProviderHosts = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
]);

/**
 * Whether a local base URL uses `http:` with a hostname in the allowed
 * loopback hostname set (`localhost`, `127.0.0.1`, `::1`, `[::1]`). When `pin`
 * is given, also requires the parsed hostname to be in `pin.hosts` (intersected
 * with that set), the effective port to equal `pin.port`, no `@` in the
 * authority component, and no `?` or `#` characters in the URL string.
 */
export function isAllowedLocalProviderBaseUrl(
  baseUrl: string,
  pin?: { port: string; hosts?: ReadonlySet<string> },
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:") return false;
  const host = parsed.hostname.toLowerCase();
  if (!allowedLocalProviderHosts.has(host)) return false;
  if (pin !== undefined) {
    if (pin.hosts !== undefined && !pin.hosts.has(host)) {
      return false;
    }
    const authority = baseUrl.slice("http://".length).split(/[/?#]/, 1)[0];
    if (
      authority.includes("@") ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.search !== "" ||
      parsed.hash !== "" ||
      baseUrl.includes("?") ||
      baseUrl.includes("#")
    ) {
      return false;
    }
    const port = parsed.port || "80";
    if (port !== pin.port) return false;
  }
  return true;
}

/**
 * Whether a hosted base URL is https — and, when the caller pins an expected
 * host and optional path allowlist, exactly that host on the default port and
 * an exact allowed path. The pin is what keeps a credential from traveling
 * to a different (still-https) endpoint named by catalog data; `URL`
 * normalizes an explicit `:443` to an empty port, so the port check rejects
 * only genuinely non-default ports.
 */
export function isAllowedHostedProviderBaseUrl(
  baseUrl: string,
  expectedHost?: string,
  allowedPaths?: readonly string[],
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    return false;
  }
  if (
    expectedHost !== undefined &&
    (parsed.hostname !== expectedHost || parsed.port !== "")
  ) {
    return false;
  }
  if (allowedPaths !== undefined) {
    const normalizedPath = parsed.pathname.replace(/\/+$/, "");
    if (!allowedPaths.some((p) => normalizedPath === p.replace(/\/+$/, ""))) {
      return false;
    }
  }
  return true;
}
