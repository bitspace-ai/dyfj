import { createBoundedTextBuffer } from "../../kernel/mod.ts";
import {
  MAX_PERSISTED_THINKING_BYTES,
  THINKING_TRUNCATION_SUFFIX,
} from "../../contract/mod.ts";

export function acpMessageSeparator(
  previousMessageId: unknown,
  messageId: unknown,
  previousTextEnding: string | undefined,
): string {
  if (previousTextEnding === undefined || previousMessageId === messageId) return "";
  if (previousTextEnding.endsWith("\n\n")) return "";
  return previousTextEnding.endsWith("\n") ? "\n" : "\n\n";
}

function textFromUpdate(update: Record<string, unknown>): string | null {
  if (update.sessionUpdate !== "agent_message_chunk") return null;
  const content = update.content;
  if (typeof content !== "object" || content === null) return null;
  const block = content as Record<string, unknown>;
  return block.type === "text" && typeof block.text === "string"
    ? block.text
    : null;
}

/** One prompt's display stream; the returned text stays verbatim for recording. */
export function acpTextDisplay(onTextDelta?: (text: string) => void) {
  let previousMessageId: unknown;
  let previousTextEnding: string | undefined;
  return (update: Record<string, unknown>): string | null => {
    const delta = textFromUpdate(update);
    if (delta === null) return null;
    const separator = acpMessageSeparator(
      previousMessageId, update.messageId, previousTextEnding,
    );
    if (separator !== "") onTextDelta?.(separator);
    onTextDelta?.(delta);
    previousMessageId = update.messageId;
    previousTextEnding = ((previousTextEnding ?? "") + separator + delta).slice(-2);
    return delta;
  };
}

function thoughtTextFromUpdate(update: Record<string, unknown>): string | null {
  const content = update.content;
  if (typeof content === "object" && content !== null) {
    const block = content as Record<string, unknown>;
    if (block.type === "text" && typeof block.text === "string") {
      return block.text;
    }
  }
  return typeof update.text === "string" ? update.text : null;
}

/**
 * One ACP prompt's bounded thought-chunk accumulator for `events.thinking`.
 * Returns `true` from `record()` whenever the update is a thought chunk so the
 * caller can also emit live progress pulses without checking the update twice.
 */
export function acpThoughtCapture(): {
  record(update: Record<string, unknown>): boolean;
  finish(): string | undefined;
} {
  const buffer = createBoundedTextBuffer(
    MAX_PERSISTED_THINKING_BYTES,
    THINKING_TRUNCATION_SUFFIX,
  );
  return {
    record(update: Record<string, unknown>): boolean {
      if (
        update.sessionUpdate !== "agent_thought_chunk" &&
        update.sessionUpdate !== "thought_chunk"
      ) {
        return false;
      }
      const delta = thoughtTextFromUpdate(update);
      if (delta !== null && delta.length > 0) buffer.append(delta);
      return true;
    },
    finish(): string | undefined {
      return buffer.finish();
    },
  };
}
