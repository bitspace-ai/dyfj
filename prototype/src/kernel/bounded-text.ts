/**
 * Streaming UTF-8 byte-bounded text accumulator.
 *
 * Accumulates incoming text chunks up to a caller-supplied UTF-8 byte ceiling.
 * Once the ceiling is exceeded, subsequent chunks are ignored in O(1) time and
 * memory, and the accumulated prefix is trimmed on a UTF-8 character boundary
 * to make room for the caller's truncation suffix.
 *
 * Holds no runtime policy: callers choose limits and markers.
 */
import { utf8SafePrefix } from "./utf8.ts";

export interface BoundedTextBuffer {
  /** Append one text chunk; ignored once the byte ceiling has been exceeded. */
  append(chunk: string): void;
  /** Whether incoming text exceeded the byte ceiling and was clipped. */
  readonly truncated: boolean;
  /**
   * Return the bounded string, or `undefined` when no non-whitespace text was
   * observed. Guaranteed to encode to at most `maxBytes` UTF-8 bytes.
   */
  finish(): string | undefined;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Slice `text` to at most `maxCodeUnits` UTF-16 code units without splitting a
 * surrogate pair at the end.
 */
function safeCodeUnitPrefix(text: string, maxCodeUnits: number): string {
  if (text.length <= maxCodeUnits) return text;
  let end = Math.max(0, maxCodeUnits);
  if (
    end > 0 &&
    end < text.length &&
    text.charCodeAt(end - 1) >= 0xd800 &&
    text.charCodeAt(end - 1) <= 0xdbff &&
    text.charCodeAt(end) >= 0xdc00 &&
    text.charCodeAt(end) <= 0xdfff
  ) {
    end -= 1;
  }
  return text.slice(0, end);
}

/** Create a bounded UTF-8 text accumulator capped at `maxBytes`. */
export function createBoundedTextBuffer(
  maxBytes: number,
  truncationSuffix = "",
): BoundedTextBuffer {
  const limit = Number.isFinite(maxBytes) ? Math.max(0, Math.floor(maxBytes)) : 0;
  const rawSuffixBytes = encoder.encode(truncationSuffix);
  const suffixBytes = utf8SafePrefix(rawSuffixBytes, limit);
  const suffixText = decoder.decode(suffixBytes);
  const contentBudgetWhenTruncated = Math.max(0, limit - suffixBytes.byteLength);

  const parts: string[] = [];
  let usedBytes = 0;
  let truncated = false;
  let hasNonWhitespace = false;

  return {
    append(chunk: string): void {
      if (
        limit === 0 ||
        truncated ||
        typeof chunk !== "string" ||
        chunk.length === 0
      ) {
        return;
      }
      if (!hasNonWhitespace && chunk.trim().length > 0) {
        hasNonWhitespace = true;
      }
      // Every UTF-16 code unit encodes to at least 1 UTF-8 byte, so slicing to
      // `remaining + 2` code units bounds peak allocation even on huge chunks
      // while preserving exact overflow detection.
      const remaining = limit - usedBytes;
      const candidate = chunk.length > remaining + 2
        ? safeCodeUnitPrefix(chunk, remaining + 2)
        : chunk;
      const encoded = encoder.encode(candidate);
      if (usedBytes + encoded.byteLength <= limit && candidate.length === chunk.length) {
        parts.push(chunk);
        usedBytes += encoded.byteLength;
        return;
      }
      // Overflowed `limit`: keep only what fits inside `contentBudgetWhenTruncated`
      // and ignore all further chunks.
      truncated = true;
      const combined = encoder.encode(parts.join("") + candidate);
      const clipped = decoder.decode(
        utf8SafePrefix(combined, contentBudgetWhenTruncated),
      );
      parts.length = 0;
      if (clipped.length > 0) parts.push(clipped);
      usedBytes = contentBudgetWhenTruncated;
    },
    get truncated(): boolean {
      return truncated;
    },
    finish(): string | undefined {
      if (!hasNonWhitespace || limit === 0) return undefined;
      const body = parts.join("");
      if (!truncated) return body;
      return body + suffixText;
    },
  };
}
