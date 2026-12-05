/**
 * OTLP/HTTP JSON endpoint guard and bounded POST transport.
 *
 * Mirrors the loopback/HTTPS boundary of `prototype/src/config/memory-url.ts`:
 * plain HTTP is permitted only to canonical loopback hosts; non-loopback
 * destinations require HTTPS, reject embedded credentials, and refuse
 * `--include-content` payloads fail-closed.
 */

import type { OtlpExportTraceServiceRequest } from "./otlp-mapper.ts";

export interface OtlpEndpointPolicy {
  includeContent: boolean;
}

export interface PostOtlpOptions extends OtlpEndpointPolicy {
  timeoutMs?: number;
  headers?: Readonly<Record<string, string>>;
}

export interface PostOtlpResult {
  batchesSent: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_ERROR_BODY_CHARS = 240;

/** Canonical loopback hosts, the only destination allowed for plain HTTP or content payloads. */
export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === "localhost" || lower === "::1" || lower === "[::1]") {
    return true;
  }
  // Strict dotted-quad 127.0.0.0/8 check so hostnames like 127.attacker.example
  // are never treated as loopback.
  const quad = lower.match(/^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  return quad !== null && quad.slice(1).every((octet) => Number(octet) <= 255);
}

/** Validate an OTLP/HTTP endpoint URL against transport and content-privacy policy. */
export function assertOtlpEndpoint(
  url: string,
  policy: OtlpEndpointPolicy,
): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("OTLP endpoint is not a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("OTLP endpoint must use http:// or https://");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("OTLP endpoint must not include embedded credentials");
  }
  const loopback = isLoopbackHostname(parsed.hostname);
  if (parsed.protocol === "http:" && !loopback) {
    throw new Error(
      "OTLP endpoint must use https:// for non-loopback hosts (plain http:// is allowed only for loopback)",
    );
  }
  if (policy.includeContent && !loopback) {
    throw new Error(
      "--include-content is restricted to canonical loopback OTLP endpoints (or --out to a local file)",
    );
  }
  return parsed;
}

/** POST OTLP/HTTP JSON trace batches to a validated endpoint. */
export async function postOtlpTraces(
  endpoint: string,
  batches: readonly OtlpExportTraceServiceRequest[],
  options: PostOtlpOptions,
): Promise<PostOtlpResult> {
  const parsed = assertOtlpEndpoint(endpoint, {
    includeContent: options.includeContent,
  });
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error("timeoutMs must be a positive integer");
  }

  let batchesSent = 0;
  for (const batch of batches) {
    const response = await fetch(parsed, {
      method: "POST",
      headers: {
        ...(options.headers ?? {}),
        "content-type": "application/json",
      },
      body: JSON.stringify(batch),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      const body = (await response.text().catch(() => ""))
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, MAX_ERROR_BODY_CHARS);
      throw new Error(
        `OTLP export failed with HTTP ${response.status}` +
          (body.length > 0 ? `: ${body}` : ""),
      );
    }
    batchesSent += 1;
  }
  return { batchesSent };
}
