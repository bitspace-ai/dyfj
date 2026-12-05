/**
 * OTLP/HTTP endpoint guard and chunked POST transport (protobuf by default,
 * JSON optional).
 *
 * Mirrors the loopback/HTTPS boundary of `prototype/src/config/memory-url.ts`:
 * plain HTTP is permitted only to literal `127.0.0.0/8`, `::1`, or `localhost`;
 * non-loopback destinations require HTTPS, reject embedded credentials, and
 * refuse `--include-content` payloads. Redirects are refused (`redirect:
 * "manual"`) so a 3xx reply can never steer a POST or content payload off the
 * validated target.
 */

import type { OtlpExportTraceServiceRequest } from "./otlp-mapper.ts";
import { encodeExportTraceServiceRequest } from "./otlp-protobuf.ts";

export type OtlpWireFormat = "protobuf" | "json";

export interface OtlpEndpointPolicy {
  includeContent: boolean;
}

export interface PostOtlpOptions extends OtlpEndpointPolicy {
  format?: OtlpWireFormat;
  timeoutMs?: number;
  headers?: Readonly<Record<string, string>>;
}

export interface PostOtlpResult {
  batchesSent: number;
}

export const DEFAULT_TIMEOUT_MS = 15_000;
export const MAX_TIMEOUT_MS = 300_000;
const MAX_ERROR_READ_BYTES = 4_096;
const MAX_ERROR_BODY_CHARS = 240;

/** Literal 127.0.0.0/8, ::1, or the name `localhost` (DNS resolution is not checked). */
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
      "--include-content is restricted to loopback OTLP endpoints (or --out to a local file)",
    );
  }
  return parsed;
}

async function readBoundedErrorSnippet(response: Response): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < MAX_ERROR_READ_BYTES) {
      const { done, value } = await reader.read();
      if (done || value === undefined) break;
      const take = Math.min(value.byteLength, MAX_ERROR_READ_BYTES - total);
      chunks.push(take === value.byteLength ? value : value.subarray(0, take));
      total += take;
    }
  } catch {
    // Ignore read errors while building an error diagnostic.
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks)
    .toString("utf8")
    .replace(/\s+/g, " ")
    // Escape remaining C0/C1 control characters (e.g. ANSI ESC) so a hostile
    // collector error body cannot inject terminal escape sequences into stderr.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, (ch) =>
      `\\x${ch.charCodeAt(0).toString(16).padStart(2, "0")}`)
    .trim()
    .slice(0, MAX_ERROR_BODY_CHARS);
}

/** POST OTLP/HTTP trace batches (protobuf by default, JSON optional) to a validated endpoint, refusing redirects. */
export async function postOtlpTraces(
  endpoint: string,
  batches: readonly OtlpExportTraceServiceRequest[],
  options: PostOtlpOptions,
): Promise<PostOtlpResult> {
  const parsed = assertOtlpEndpoint(endpoint, {
    includeContent: options.includeContent,
  });
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(`timeoutMs must be an integer between 1 and ${MAX_TIMEOUT_MS}`);
  }

  const format: OtlpWireFormat = options.format ?? "protobuf";
  let batchesSent = 0;
  const totalBatches = batches.length;
  for (const batch of batches) {
    const contentType = format === "protobuf"
      ? "application/x-protobuf"
      : "application/json";
    const body = format === "protobuf"
      ? Buffer.from(encodeExportTraceServiceRequest(batch))
      : JSON.stringify(batch);
    const response = await fetch(parsed, {
      method: "POST",
      redirect: "manual",
      headers: {
        ...(options.headers ?? {}),
        "content-type": contentType,
      },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      throw new Error(
        `OTLP export refused redirect (HTTP ${response.status}) after delivering ${batchesSent}/${totalBatches} batch(es)`,
      );
    }
    if (!response.ok) {
      const body = await readBoundedErrorSnippet(response);
      throw new Error(
        `OTLP export failed with HTTP ${response.status} after delivering ${batchesSent}/${totalBatches} batch(es)` +
          (body.length > 0 ? `: ${body}` : ""),
      );
    }
    await response.body?.cancel().catch(() => {});
    batchesSent += 1;
  }
  return { batchesSent };
}
