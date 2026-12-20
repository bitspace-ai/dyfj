/**
 * `WorkbenchConfig` + `loadConfig`: the daily-driver engine defaults that carry
 * a config-file layer (companion model, permission level, paid posture, budget
 * limits, agent step limit).
 *
 * Config is startup posture, NOT session state. The model for THIS turn, the
 * workspace, and the principal ride the request — not this file. Anything the
 * app *writes* (last-used, learned prefs) belongs in a separate app-owned state
 * store, never here — so config.toml stays a pristine, hand-edited file and
 * comment-preserving writes are a non-problem.
 *
 * Precedence: defaults → ~/.dyfj/config.toml → environment → per-request
 * overrides (the last applied above this, at the turn boundary).
 */

import { readCodexEnvironmentConfig } from "./codex-environment.ts";
import {
  parseRemoteGitConfig,
  validateRemoteGitSshAuthSock,
} from "./remote-git-config.ts";
import {
  type DecisionsConfig,
  parseDecisionsConfig,
} from "./decisions-config.ts";
import {
  parseWorkspacesConfig,
  type WorkspacesConfig,
} from "./workspaces-config.ts";
import { parseDispatchConfig } from "./dispatch-config.ts";
import {
  type OpenRouterConfig,
  parseOpenRouterConfig,
} from "./openrouter-config.ts";
import { type Env, processEnv } from "./env.ts";
import { readTextFile as defaultReadTextFile } from "./read-text-file.ts";
import {
  type CodexReasoningEffort,
  codexReasoningEffortRefusal,
  isCodexReasoningEffort,
  type PermissionLevel,
  schemaBooleanDefault,
  schemaEnvVar,
  schemaNumberDefault,
} from "./schema.ts";
import {
  configFilePath,
  configLabel,
  defaultParseToml,
  type LoadConfigDeps,
  readBoolean,
  readConfigFile,
  readNumber,
  readString,
} from "./toml.ts";
import {
  MAX_OPERATOR_INSTRUCTIONS_PATH_BYTES,
  parseBooleanEnv,
  readIntegerEnv,
  readMaxToolSteps,
  readPositiveUsd,
  readStepExtension,
  RETIRED_ANOMALY_REPLACEMENT,
  validateLevel,
  validateMaxToolSteps,
  validateOperatorInstructionsPath,
  validatePositiveUsd,
  validateToolStepsWithinCeiling,
} from "./values.ts";

export { MAX_OPERATOR_INSTRUCTIONS_PATH_BYTES };

export interface WorkbenchConfig {
  /**
   * Model the engine uses when a turn doesn't specify one (null → the registry's
   * local default). A frontier slug suits the companion; per-request overrides.
   */
  defaultCompanionModel: string | null;
  /**
   * Command-policy posture: "strict" = the current per-call approval gate;
   * "operator" = auto-approves contained mutating tools (local, free,
   * workspace-write) on a loopback turn; paid/networked/exec tools still prompt.
   */
  permissionLevel: PermissionLevel;
  /**
   * Standing paid-inference posture on loopback turns: when a request omits
   * approvePaidInference, the engine falls back to this default (explicit
   * per-turn opt-in/out always wins). Non-loopback transports never inherit it.
   */
  approvePaidDefault: boolean;
  /**
   * Standing elevation of workspace AGENTS.md instructions into the
   * agent-mode system prompt. Default off: selecting a workspace does NOT
   * by itself grant its instructions system-channel authority — setting
   * this is the operator's explicit trust decision ([workspace]
   * trust_instructions / DYFJ_TRUST_WORKSPACE_INSTRUCTIONS). Loopback
   * turns only; remote transports never inherit it. Process-wide once set:
   * it applies to every loopback-selected workspace, and the injected
   * content rides the system prompt to whatever model the session selects —
   * including hosted providers, under the existing paid/hosted consent.
   */
  trustWorkspaceInstructions: boolean;
  /** Default max total USD spend across a session (startup posture). */
  defaultSessionBudgetUsd: number;
  /** Default max USD spend for a single API call (startup posture). */
  defaultPerCallBudgetUsd: number;
  /** Default max total USD spend across all sessions in a local day (startup posture). */
  defaultDailyBudgetUsd: number;
  /** Default max total USD spend in one turn (startup posture). */
  defaultTurnBudgetUsd: number;
  /** Default runaway limit: USD spend with no tool progress (startup posture). */
  defaultRunawayStallUsd: number;
  /** Maximum model↔tool loop steps in one turn (startup posture). */
  maxToolSteps: number;
  /** The highest tool-step limit a session may set for itself. */
  maxToolStepsCeiling: number;
  /**
   * Whether a turn making forward progress may step past its soft limit
   * toward the ceiling ([agent] step_extension / DYFJ_STEP_EXTENSION).
   * Off restores the old fixed limit exactly.
   */
  stepExtension: boolean;
  /**
   * The reasoning effort a Codex ChatGPT turn runs at when the turn names
   * none ([codex] reasoning_effort / DYFJ_CODEX_REASONING_EFFORT). Null
   * leaves Codex turns at `medium`.
   */
  codexReasoningEffort: CodexReasoningEffort | null;
  /**
   * Whether a Codex ChatGPT session reaches the operator's configured MCP
   * tools and eligible dispatch tools through the Workbench tool bridge
   * ([codex] workbench_tools).
   */
  codexWorkbenchTools: boolean;
  /** Project operator instructions and shared skills into the private home. */
  codexOperatorContext: boolean;
  codexPath: "operator" | "minimal";
  codexExtraPath: string[];
  codexEnvAllow: string[];
  /**
   * Codex's per-call timeout, in seconds, for a bridged Workbench tool
   * ([codex] tool_timeout_seconds), from 1 through 3600.
   */
  codexToolTimeoutSeconds: number;
  /**
   * How long, in seconds, the runtime keeps an idle Codex ChatGPT session
   * after an interactive turn ([codex] interactive_idle_seconds), from 60
   * through 86400.
   */
  codexInteractiveIdleSeconds: number;
  /**
   * The `[openrouter]` routing policy: which upstream serves an OpenRouter
   * request, whether it may fail over, and whether zero-retention upstreams
   * only. Null when the section is absent, which leaves every OpenRouter
   * request carrying only its `max_price`.
   */
  openRouterConfig: OpenRouterConfig | null;
  /**
   * The `[decisions]` section: the provider-neutral decision gate's mode,
   * backend, model and bounds. Null when the section is absent, which builds
   * no gate and makes no call. A parsed section with `mode = "off"` is
   * likewise inert - nothing in this runtime evaluates it yet.
   */
  decisions: DecisionsConfig | null;
  /**
   * The hard token ceiling for proactive transcript compression
   * ([context] compression_trigger_tokens), in estimated tokens. The effective
   * trigger is the smaller of this and the model window's proportional
   * trigger. Null keeps the proportional trigger alone.
   */
  compressionTriggerTokens: number | null;
  /**
   * The operator's `[[workspaces]]` profiles: per-repository gate, publish,
   * sandbox, dispatch and instruction-trust settings. Empty leaves the flat
   * sections as the only configuration, exactly as before profiles existed.
   */
  workspaces: WorkspacesConfig;
  /**
   * Expanded absolute path to the operator's global instructions file
   * ([context] operator_instructions / DYFJ_OPERATOR_INSTRUCTIONS), injected
   * into native loopback companion turns. Null leaves it unset (no-op).
   */
  operatorInstructions: string | null;
  /**
   * Expanded absolute path to the operator's stable SSH agent socket for
   * host-side `remote_git` ([remote_git] ssh_auth_sock /
   * DYFJ_REMOTE_GIT_SSH_AUTH_SOCK). Null leaves the setting off: no socket is
   * forwarded and no ambient SSH_AUTH_SOCK is read.
   */
  remoteGitSshAuthSock: string | null;
}

/** Bounds for `[context] compression_trigger_tokens`. */
export const MIN_COMPRESSION_TRIGGER_TOKENS = 4_096;
export const MAX_COMPRESSION_TRIGGER_TOKENS = 2_000_000;

/** The highest `[codex] tool_timeout_seconds` the loader accepts. */
export const MAX_CODEX_TOOL_TIMEOUT_SECONDS = 3600;

/** Bounds and default for `[codex] interactive_idle_seconds`. */
export const MIN_CODEX_INTERACTIVE_IDLE_SECONDS = 60;
export const MAX_CODEX_INTERACTIVE_IDLE_SECONDS = 86_400;
export const DEFAULT_CODEX_INTERACTIVE_IDLE_SECONDS = 14_400;

export const CONFIG_DEFAULTS: WorkbenchConfig = {
  defaultCompanionModel: null,
  permissionLevel: "strict",
  approvePaidDefault: schemaBooleanDefault("approvePaidDefault"),
  trustWorkspaceInstructions: schemaBooleanDefault(
    "trustWorkspaceInstructions",
  ),
  defaultSessionBudgetUsd: schemaNumberDefault("defaultSessionBudgetUsd"),
  defaultPerCallBudgetUsd: schemaNumberDefault("defaultPerCallBudgetUsd"),
  defaultDailyBudgetUsd: schemaNumberDefault("defaultDailyBudgetUsd"),
  defaultTurnBudgetUsd: schemaNumberDefault("defaultTurnBudgetUsd"),
  defaultRunawayStallUsd: schemaNumberDefault("defaultRunawayStallUsd"),
  maxToolSteps: schemaNumberDefault("maxToolSteps"),
  maxToolStepsCeiling: schemaNumberDefault("maxToolStepsCeiling"),
  stepExtension: schemaBooleanDefault("stepExtension"),
  codexReasoningEffort: null,
  codexWorkbenchTools: true,
  codexOperatorContext: true,
  codexPath: "operator",
  codexExtraPath: [],
  codexEnvAllow: [],
  codexToolTimeoutSeconds: 300,
  codexInteractiveIdleSeconds: DEFAULT_CODEX_INTERACTIVE_IDLE_SECONDS,
  openRouterConfig: null,
  decisions: null,
  compressionTriggerTokens: null,
  operatorInstructions: null,
  remoteGitSshAuthSock: null,
  // Replaced by `loadConfig` from the same parsed file; a bare default has no
  // profiles, so no workspace is matched and the flat sections apply.
  workspaces: parseWorkspacesConfig(null, "config.toml"),
};

function validateCodexToolTimeout(value: number, source: string): number {
  if (
    !Number.isInteger(value) || value < 1 ||
    value > MAX_CODEX_TOOL_TIMEOUT_SECONDS
  ) {
    throw new Error(
      `config: invalid Codex tool timeout from ${source} (expected an ` +
        `integer from 1 through ${MAX_CODEX_TOOL_TIMEOUT_SECONDS} seconds)`,
    );
  }
  return value;
}

function validateCodexInteractiveIdleSeconds(
  value: number,
  source: string,
): number {
  if (
    !Number.isInteger(value) ||
    value < MIN_CODEX_INTERACTIVE_IDLE_SECONDS ||
    value > MAX_CODEX_INTERACTIVE_IDLE_SECONDS
  ) {
    throw new Error(
      `config: invalid Codex interactive idle limit from ${source} (expected ` +
        `an integer from ${MIN_CODEX_INTERACTIVE_IDLE_SECONDS} through ` +
        `${MAX_CODEX_INTERACTIVE_IDLE_SECONDS} seconds)`,
    );
  }
  return value;
}

function validateCompressionTriggerTokens(
  value: number,
  source: string,
): number {
  if (
    !Number.isInteger(value) || value < MIN_COMPRESSION_TRIGGER_TOKENS ||
    value > MAX_COMPRESSION_TRIGGER_TOKENS
  ) {
    throw new Error(
      `config: invalid compression trigger from ${source} (expected an ` +
        `integer from ${MIN_COMPRESSION_TRIGGER_TOKENS} through ` +
        `${MAX_COMPRESSION_TRIGGER_TOKENS} tokens)`,
    );
  }
  return value;
}

function validateDispatchTimeout(
  table: Record<string, unknown> | null,
  path: string,
  env: import("./env.ts").Env,
  timeout: number,
  bridgeEnabled: boolean,
): void {
  const dispatch = parseDispatchConfig(table, path, env);
  if (bridgeEnabled && dispatch !== null && dispatch.maxWaitSeconds >= timeout) {
    throw new Error(
      "config: [dispatch] max_wait_seconds must be below [codex] tool_timeout_seconds",
    );
  }
}

function validateCodexReasoningEffort(
  value: string,
  source: string,
): CodexReasoningEffort {
  if (isCodexReasoningEffort(value)) return value;
  throw new Error(`config: ${codexReasoningEffortRefusal(source)}`);
}

function applyCodexFileConfig(
  config: WorkbenchConfig,
  table: Record<string, unknown>,
  fileLabel: string,
): void {
  Object.assign(config, readCodexEnvironmentConfig(table));
  const fileEffort = readString(table, "codex", "reasoning_effort");
  if (fileEffort !== undefined) {
    config.codexReasoningEffort = validateCodexReasoningEffort(
      fileEffort,
      `${fileLabel} [codex].reasoning_effort`,
    );
  }
  const fileOperatorContext = readBoolean(table, "codex", "operator_context");
  if (fileOperatorContext !== undefined) {
    config.codexOperatorContext = fileOperatorContext;
  }
  const fileWorkbenchTools = readBoolean(table, "codex", "workbench_tools");
  if (fileWorkbenchTools !== undefined) {
    config.codexWorkbenchTools = fileWorkbenchTools;
  }
  const fileToolTimeout = readNumber(table, "codex", "tool_timeout_seconds");
  if (fileToolTimeout !== undefined) {
    config.codexToolTimeoutSeconds = validateCodexToolTimeout(
      fileToolTimeout,
      `${fileLabel} [codex].tool_timeout_seconds`,
    );
  }
  const fileInteractiveIdle = readNumber(
    table,
    "codex",
    "interactive_idle_seconds",
  );
  if (fileInteractiveIdle !== undefined) {
    config.codexInteractiveIdleSeconds = validateCodexInteractiveIdleSeconds(
      fileInteractiveIdle,
      `${fileLabel} [codex].interactive_idle_seconds`,
    );
  }
}

/** The env layer: every override that wins over the config file. */
function applyEnvLayer(config: WorkbenchConfig, env: Env): void {
  const envEffort = env.get(schemaEnvVar("codexReasoningEffort"));
  if (envEffort !== undefined && envEffort !== "") {
    config.codexReasoningEffort = validateCodexReasoningEffort(
      envEffort,
      schemaEnvVar("codexReasoningEffort"),
    );
  }
  const envModel = env.get("DYFJ_WORKBENCH_MODEL");
  if (envModel !== undefined && envModel !== "") {
    config.defaultCompanionModel = envModel;
  }
  const envLevel = env.get("DYFJ_PERMISSION_LEVEL");
  if (envLevel !== undefined && envLevel !== "") {
    config.permissionLevel = validateLevel(envLevel, "DYFJ_PERMISSION_LEVEL");
  }
  const envApprovePaid = env.get(schemaEnvVar("approvePaidDefault"));
  if (envApprovePaid !== undefined && envApprovePaid !== "") {
    config.approvePaidDefault = parseBooleanEnv(
      envApprovePaid,
      schemaEnvVar("approvePaidDefault"),
    );
  }
  const envTrustInstructions = env.get(
    schemaEnvVar("trustWorkspaceInstructions"),
  );
  if (envTrustInstructions !== undefined && envTrustInstructions !== "") {
    config.trustWorkspaceInstructions = parseBooleanEnv(
      envTrustInstructions,
      schemaEnvVar("trustWorkspaceInstructions"),
    );
  }
  config.defaultSessionBudgetUsd = readPositiveUsd(
    env,
    schemaEnvVar("defaultSessionBudgetUsd"),
    config.defaultSessionBudgetUsd,
  );
  config.defaultPerCallBudgetUsd = readPositiveUsd(
    env,
    schemaEnvVar("defaultPerCallBudgetUsd"),
    config.defaultPerCallBudgetUsd,
  );
  config.defaultDailyBudgetUsd = readPositiveUsd(
    env,
    schemaEnvVar("defaultDailyBudgetUsd"),
    config.defaultDailyBudgetUsd,
  );
  config.defaultTurnBudgetUsd = readPositiveUsd(
    env,
    schemaEnvVar("defaultTurnBudgetUsd"),
    config.defaultTurnBudgetUsd,
  );
  config.defaultRunawayStallUsd = readPositiveUsd(
    env,
    schemaEnvVar("defaultRunawayStallUsd"),
    config.defaultRunawayStallUsd,
  );
  config.maxToolSteps = readMaxToolSteps(
    env,
    schemaEnvVar("maxToolSteps"),
    config.maxToolSteps,
  );
  config.maxToolStepsCeiling = readMaxToolSteps(
    env,
    schemaEnvVar("maxToolStepsCeiling"),
    config.maxToolStepsCeiling,
  );
  validateToolStepsWithinCeiling(
    config.maxToolSteps,
    config.maxToolStepsCeiling,
  );
  config.stepExtension = readStepExtension(
    env,
    schemaEnvVar("stepExtension"),
    config.stepExtension,
  );
  const envCompressionTrigger = env.get(
    schemaEnvVar("compressionTriggerTokens"),
  );
  if (envCompressionTrigger !== undefined && envCompressionTrigger !== "") {
    config.compressionTriggerTokens = validateCompressionTriggerTokens(
      readIntegerEnv(
        envCompressionTrigger,
        schemaEnvVar("compressionTriggerTokens"),
      ),
      schemaEnvVar("compressionTriggerTokens"),
    );
  }
  const envOperatorInstructions = env.get(schemaEnvVar("operatorInstructions"));
  if (envOperatorInstructions !== undefined) {
    config.operatorInstructions = validateOperatorInstructionsPath(
      envOperatorInstructions,
      schemaEnvVar("operatorInstructions"),
      env,
    );
  }
  const envRemoteGitSock = env.get(schemaEnvVar("remoteGitSshAuthSock"));
  if (envRemoteGitSock !== undefined && envRemoteGitSock !== "") {
    config.remoteGitSshAuthSock = validateRemoteGitSshAuthSock(
      envRemoteGitSock,
      env,
      schemaEnvVar("remoteGitSshAuthSock"),
    );
  }
}

/**
 * Resolve the engine config with precedence defaults → file → env. A missing
 * file is fine (defaults). A malformed file or an invalid value throws — fail
 * loud at startup rather than silently mis-configure the runtime.
 */
export async function loadConfig(
  deps: LoadConfigDeps = {},
): Promise<WorkbenchConfig> {
  const env = deps.env ?? processEnv;
  const readTextFile = deps.readTextFile ?? defaultReadTextFile;
  const parseToml = deps.parseToml ?? defaultParseToml;
  const path = configFilePath(env);

  const config: WorkbenchConfig = { ...CONFIG_DEFAULTS };

  // ── file layer ──
  const table = await readConfigFile(path, readTextFile, parseToml);
  if (table) {
    const fileModel = readString(table, "companion", "default_model");
    if (fileModel !== undefined && fileModel !== "") {
      config.defaultCompanionModel = fileModel;
    }
    const fileLevel = readString(table, "permissions", "level");
    if (fileLevel !== undefined) {
      config.permissionLevel = validateLevel(fileLevel, configLabel(path));
    }
    const fileApprovePaid = readBoolean(table, "paid", "approve_paid_default");
    if (fileApprovePaid !== undefined) {
      config.approvePaidDefault = fileApprovePaid;
    }
    const fileTrustInstructions = readBoolean(
      table,
      "workspace",
      "trust_instructions",
    );
    if (fileTrustInstructions !== undefined) {
      config.trustWorkspaceInstructions = fileTrustInstructions;
    }
    const fileSessionBudget = readNumber(
      table,
      "budget",
      "session_limit_usd",
    );
    if (fileSessionBudget !== undefined) {
      config.defaultSessionBudgetUsd = validatePositiveUsd(
        fileSessionBudget,
        `${configLabel(path)} [budget].session_limit_usd`,
      );
    }
    const fileDailyBudget = readNumber(
      table,
      "budget",
      "daily_limit_usd",
    );
    if (fileDailyBudget !== undefined) {
      config.defaultDailyBudgetUsd = validatePositiveUsd(
        fileDailyBudget,
        `${configLabel(path)} [budget].daily_limit_usd`,
      );
    }
    const filePerCallBudget = readNumber(
      table,
      "budget",
      "per_call_limit_usd",
    );
    if (filePerCallBudget !== undefined) {
      config.defaultPerCallBudgetUsd = validatePositiveUsd(
        filePerCallBudget,
        `${configLabel(path)} [budget].per_call_limit_usd`,
      );
    }
    const fileTurnBudget = readNumber(table, "budget", "turn_limit_usd");
    if (fileTurnBudget !== undefined) {
      config.defaultTurnBudgetUsd = validatePositiveUsd(
        fileTurnBudget,
        `${configLabel(path)} [budget].turn_limit_usd`,
      );
    }
    const fileStallBudget = readNumber(table, "budget", "runaway_stall_usd");
    if (fileStallBudget !== undefined) {
      config.defaultRunawayStallUsd = validatePositiveUsd(
        fileStallBudget,
        `${configLabel(path)} [budget].runaway_stall_usd`,
      );
    }
    if (table.anomaly !== undefined) {
      throw new Error(
        `config: ${
          configLabel(path)
        } [anomaly] is no longer supported; ${RETIRED_ANOMALY_REPLACEMENT}`,
      );
    }
    const fileMaxToolSteps = readNumber(table, "agent", "max_tool_steps");
    if (fileMaxToolSteps !== undefined) {
      config.maxToolSteps = validateMaxToolSteps(
        fileMaxToolSteps,
        `${configLabel(path)} [agent].max_tool_steps`,
      );
    }
    applyCodexFileConfig(config, table, configLabel(path));
    config.openRouterConfig = parseOpenRouterConfig(table, path);
    config.decisions = parseDecisionsConfig(table, path);
    config.workspaces = parseWorkspacesConfig(table, path, env);
    const remoteGit = parseRemoteGitConfig(table, path, env);
    config.remoteGitSshAuthSock = remoteGit.sshAuthSock;
    const fileCompressionTrigger = readNumber(
      table,
      "context",
      "compression_trigger_tokens",
    );
    if (fileCompressionTrigger !== undefined) {
      config.compressionTriggerTokens = validateCompressionTriggerTokens(
        fileCompressionTrigger,
        `${configLabel(path)} [context].compression_trigger_tokens`,
      );
    }
    const fileOperatorInstructions = readString(
      table,
      "context",
      "operator_instructions",
    );
    if (fileOperatorInstructions !== undefined) {
      config.operatorInstructions = validateOperatorInstructionsPath(
        fileOperatorInstructions,
        `${configLabel(path)} [context].operator_instructions`,
        env,
      );
    }
    const fileCeiling = readNumber(table, "agent", "max_tool_steps_ceiling");
    if (fileCeiling !== undefined) {
      config.maxToolStepsCeiling = validateMaxToolSteps(
        fileCeiling,
        `${configLabel(path)} [agent].max_tool_steps_ceiling`,
      );
    }
    const fileStepExtension = readBoolean(
      table,
      "agent",
      "step_extension",
    );
    if (fileStepExtension !== undefined) {
      config.stepExtension = fileStepExtension;
    }
  }

  applyEnvLayer(config, env);

  validateDispatchTimeout(
    table, path, env, config.codexToolTimeoutSeconds, config.codexWorkbenchTools,
  );

  return config;
}
