/**
 * The `[decisions]` table: the provider-neutral decision gate's configuration
 * (`prototype/src/contract/decision.ts`).
 *
 *   [decisions]
 *   mode = "shadow"
 *   provider = "typesafe-jev"
 *   model = "jev-latest"
 *   timeout_ms = 3000
 *   max_state_bytes = 16384
 *   turn_limit_usd = 0.01
 *   hooks = ["pre_turn", "post_tool"]
 *
 * Absent `[decisions]` means null. This module constructs and evaluates no
 * gate. The static provider host and environment grants are declared separately
 * and apply regardless of table presence or mode. A present table is validated
 * strictly at load - a bad value fails boot loudly rather than silently
 * disabling the gate.
 *
 * `mode = "off"` is the explicit disabled form; it parses (so an operator can
 * park the section and keep their other keys) and builds no gate.
 * In `mode = "shadow"` the engine records evaluations without changing routing.
 * Both hooks share the optional per-turn ceiling. Zero skips every call.
 *
 * Hook names are validated here, so an unknown hook fails at config load.
 */

import { processEnv } from "./env.ts";
import { readTextFile as defaultReadTextFile } from "./read-text-file.ts";
import {
  configFilePath,
  configLabel,
  defaultParseToml,
  type LoadConfigDeps,
  readConfigFile,
} from "./toml.ts";

/**
 * The hook points `[decisions] hooks` may name. `config/` and `contract/` are
 * both layer 1, and the `arch.imports` lane refuses an import between them
 * (`scripts/arch-layers.json` lists no same-layer edge for this pair), so the
 * names are declared here too; `decisions-config.test.ts` holds this list to
 * `contract/decision.ts`'s `DECISION_HOOK_POINTS`; the test fails if the lists
 * differ.
 */
export type DecisionHookName = "pre_turn" | "post_tool";

export const DECISION_HOOK_NAMES: readonly DecisionHookName[] = Object.freeze([
  "pre_turn",
  "post_tool",
]);

/** Whether `value` names a hook point this table accepts. */
export function isDecisionHookName(value: unknown): value is DecisionHookName {
  return value === "pre_turn" || value === "post_tool";
}

/**
 * The disabled and shadow postures. Neither permits agent-routing changes;
 * both are configuration only in this slice, with no evaluator built yet.
 */
export type DecisionsMode = "off" | "shadow";

/** The modes this table accepts, in the order they are documented. */
export const DECISIONS_MODES: readonly DecisionsMode[] = Object.freeze([
  "off",
  "shadow",
]);

/** The decision backends this table accepts. */
export type DecisionsProvider = "typesafe-jev";

export const DECISIONS_PROVIDERS: readonly DecisionsProvider[] = Object.freeze([
  "typesafe-jev",
]);

export const DEFAULT_DECISIONS_MODE: DecisionsMode = "off";
export const DEFAULT_DECISIONS_PROVIDER: DecisionsProvider = "typesafe-jev";
export const DEFAULT_DECISION_MODEL = "jev-latest";
export const DEFAULT_DECISION_TIMEOUT_MS = 3_000;
export const DEFAULT_DECISION_MAX_STATE_BYTES = 16_384;
export const DEFAULT_DECISIONS_HOOKS: readonly DecisionHookName[] =
  Object.freeze([...DECISION_HOOK_NAMES]);

export const MIN_DECISION_TIMEOUT_MS = 250;
export const MAX_DECISION_TIMEOUT_MS = 10_000;
export const MIN_DECISION_MAX_STATE_BYTES = 1_024;
export const MAX_DECISION_MAX_STATE_BYTES = 32_768;

const DECISIONS_KEYS: ReadonlySet<string> = new Set([
  "mode",
  "provider",
  "model",
  "timeout_ms",
  "max_state_bytes",
  "turn_limit_usd",
  "hooks",
]);

export interface DecisionsConfig {
  readonly mode: DecisionsMode;
  readonly provider: DecisionsProvider;
  readonly model: string;
  /** Per-call timeout in milliseconds. */
  readonly timeoutMs: number;
  /** UTF-8 byte ceiling for the state packet sent to the decision model. */
  readonly maxStateBytes: number;
  readonly turnLimitUsd?: number;
  /** Hook points the gate is asked at in the intended gate. Empty enables none. */
  readonly hooks: readonly DecisionHookName[];
}

function readMode(value: unknown, where: string): DecisionsMode {
  if (value === undefined) return DEFAULT_DECISIONS_MODE;
  if (typeof value === "string" && (DECISIONS_MODES as readonly string[]).includes(value)) {
    return value as DecisionsMode;
  }
  throw new Error(
    `config: decisions.mode must be one of ${DECISIONS_MODES.join(", ")} ` +
      `in ${configLabel(where)}`,
  );
}

function readProvider(value: unknown, where: string): DecisionsProvider {
  if (value === undefined) return DEFAULT_DECISIONS_PROVIDER;
  if (
    typeof value === "string" &&
    (DECISIONS_PROVIDERS as readonly string[]).includes(value)
  ) {
    return value as DecisionsProvider;
  }
  throw new Error(
    `config: decisions.provider must be one of ` +
      `${DECISIONS_PROVIDERS.join(", ")} in ${configLabel(where)}`,
  );
}

/**
 * The model identifier only. The value is echoed nowhere in the error: a
 * mistyped key is as likely as a mistyped model name in that spot.
 */
function readModel(value: unknown, where: string): string {
  if (value === undefined) return DEFAULT_DECISION_MODEL;
  if (typeof value === "string" && value.trim() !== "" && value.length <= 256) {
    return value;
  }
  throw new Error(
    `config: decisions.model must be a non-empty string of at most 256 ` +
      `characters in ${configLabel(where)}`,
  );
}

function readBoundedInteger(
  value: unknown,
  key: string,
  fallback: number,
  min: number,
  max: number,
  where: string,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(
      `config: decisions.${key} must be an integer from ${min} to ${max} ` +
        `in ${configLabel(where)}`,
    );
  }
  if (value < min || value > max) {
    throw new Error(
      `config: decisions.${key} must be an integer from ${min} to ${max} ` +
        `in ${configLabel(where)}`,
    );
  }
  return value;
}

function readHooks(value: unknown, where: string): readonly DecisionHookName[] {
  if (value === undefined) return DEFAULT_DECISIONS_HOOKS;
  if (!Array.isArray(value)) {
    throw new Error(
      `config: decisions.hooks must be an array of hook names ` +
        `(${DECISION_HOOK_NAMES.join(", ")}) in ${configLabel(where)}`,
    );
  }
  if (value.length > DECISION_HOOK_NAMES.length) {
    throw new Error(
      `config: decisions.hooks accepts at most ${DECISION_HOOK_NAMES.length} ` +
        `entries in ${configLabel(where)}`,
    );
  }
  const hooks: DecisionHookName[] = [];
  for (const entry of value) {
    if (!isDecisionHookName(entry)) {
      throw new Error(
        `config: decisions.hooks must name only ` +
          `${DECISION_HOOK_NAMES.join(", ")} in ${configLabel(where)}`,
      );
    }
    // A repeated hook would ask the same question twice per turn; collapse it.
    if (!hooks.includes(entry)) hooks.push(entry);
  }
  // Keep a stable evaluation order whatever order the file lists.
  return Object.freeze(
    DECISION_HOOK_NAMES.filter((hook) => hooks.includes(hook)),
  );
}

/**
 * Parse the `[decisions]` table. Returns null when the table is absent, which
 * leaves the runtime with no decision gate at all.
 */
export function parseDecisionsConfig(
  table: Record<string, unknown> | null,
  where: string,
): DecisionsConfig | null {
  if (table === null) return null;
  const section = table["decisions"];
  if (section === undefined) return null;
  if (
    typeof section !== "object" || section === null ||
    Array.isArray(section) || section instanceof Date
  ) {
    throw new Error(
      `config: [decisions] must be a table in ${configLabel(where)}`,
    );
  }
  const values = section as Record<string, unknown>;
  for (const key of Object.keys(values)) {
    if (!DECISIONS_KEYS.has(key)) {
      throw new Error(
        `config: unknown key decisions.${key} in ${configLabel(where)}`,
      );
    }
  }
  const turnLimitUsd = values["turn_limit_usd"];
  if (turnLimitUsd !== undefined &&
      (typeof turnLimitUsd !== "number" || !Number.isFinite(turnLimitUsd) || turnLimitUsd < 0)) {
    throw new Error(`config: decisions.turn_limit_usd must be finite and nonnegative in ${configLabel(where)}`);
  }
  return Object.freeze({
    ...(turnLimitUsd === undefined ? {} : { turnLimitUsd }),
    mode: readMode(values["mode"], where),
    provider: readProvider(values["provider"], where),
    model: readModel(values["model"], where),
    timeoutMs: readBoundedInteger(
      values["timeout_ms"],
      "timeout_ms",
      DEFAULT_DECISION_TIMEOUT_MS,
      MIN_DECISION_TIMEOUT_MS,
      MAX_DECISION_TIMEOUT_MS,
      where,
    ),
    maxStateBytes: readBoundedInteger(
      values["max_state_bytes"],
      "max_state_bytes",
      DEFAULT_DECISION_MAX_STATE_BYTES,
      MIN_DECISION_MAX_STATE_BYTES,
      MAX_DECISION_MAX_STATE_BYTES,
      where,
    ),
    hooks: readHooks(values["hooks"], where),
  });
}

/** Load `[decisions]` from the config file the environment names. */
export async function loadDecisionsConfig(
  deps: LoadConfigDeps = {},
): Promise<DecisionsConfig | null> {
  const env = deps.env ?? processEnv;
  const path = configFilePath(env);
  const table = await readConfigFile(
    path,
    deps.readTextFile ?? defaultReadTextFile,
    deps.parseToml ?? defaultParseToml,
  );
  return parseDecisionsConfig(table, path);
}
