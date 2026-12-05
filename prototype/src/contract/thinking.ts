/**
 * Shared persistence bounds for model reasoning (`events.thinking`).
 *
 * Dolt's `events.thinking` column is `TEXT` (65,535 bytes max). The 60 KiB
 * UTF-8 cap (truncation suffix included) stays roughly 4 KiB under that limit
 * without requiring a schema migration.
 */

export const MAX_PERSISTED_THINKING_BYTES = 60 * 1024;
export const THINKING_TRUNCATION_SUFFIX = "\n… [truncated]";
