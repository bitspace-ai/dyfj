// The `runtime` namespace: liveness, the runtime posture (`runtime/status`,
// which also carries the method catalog), and `runtime/stop`. The method
// catalog lives here because `runtime/status` is where clients read it; its
// order is the wire order of `methods` and `methodCatalog`.

import {
  isLocalWorkbenchModel,
  selectWorkbenchModel,
  type WorkbenchModel,
} from "../../providers/mod.ts";
import {
  type CodexReasoningEffort,
  AGENT_DEFAULTS,
  BUDGET_DEFAULTS,
  type CodeFingerprint,
  type PermissionLevel,
  type WorkbenchConfig,
} from "../../config/mod.ts";
import { summarizeError } from "../../contract/mod.ts";
import type { SandboxStatus } from "../../tools/mod.ts";
import type { StoreStatus } from "../../store/mod.ts";
import {
  asRecord,
  RpcError,
  RpcErrorCode,
  type RpcHandlers,
} from "../../transport/mod.ts";

export type WorkbenchMethodKind = "read" | "interactive";

export interface WorkbenchMethodSummary {
  id: string;
  namespace: string;
  kind: WorkbenchMethodKind;
}

/**
 * What a bare turn (no model/tier/hint) would route to right now — the same
 * selection the turn path runs, resolved server-side so an engine-free client
 * can render an honest posture line without reimplementing routing.
 */
export interface WorkbenchDefaultTurnModel {
  slug: string;
  displayName: string;
  tier: 0 | 1 | 2;
  local: boolean;
  reason: string;
}

/**
 * A secret pointer that did not resolve when the runtime started. Secrets
 * resolve once, at start, so the provider that reads it stays without its
 * credential until the runtime restarts. Value-free: the env var name and the
 * resolver's reason only.
 */
export type WorkbenchUnavailableSecret =
  | { envVar: string; reason: string }
  | { name: string; reason: string };

export interface WorkbenchRuntimeStatus {
  transport: "uds";
  clearance: "loopback";
  methods: string[];
  methodCatalog: WorkbenchMethodSummary[];
  defaultCompanionModel: string | null;
  /** Resolved bare-turn route; null when no model is currently routable. */
  defaultTurnModel: WorkbenchDefaultTurnModel | null;
  permissionLevel: PermissionLevel;
  approvePaidDefault: boolean;
  trustWorkspaceInstructions: boolean;
  defaultSessionBudgetUsd: number;
  defaultPerCallBudgetUsd: number;
  defaultDailyBudgetUsd: number;
  defaultTurnBudgetUsd: number;
  defaultRunawayStallUsd: number;
  maxToolSteps: number;
  /** The highest tool-step limit a session may set (`/steps N`). */
  maxToolStepsCeiling: number;
  /**
   * Whether a turn making forward progress may step past its soft limit
   * toward the ceiling. Absent from a runtime that predates it.
   */
  stepExtension?: boolean;
  /** The effort a Codex ChatGPT turn runs at when it names none. */
  codexReasoningEffort: CodexReasoningEffort;
  models: { total: number; local: number; hosted: number };
  autostarted?: boolean;
  /** Present only when a declared secret pointer failed to resolve at start. */
  unavailableSecrets?: WorkbenchUnavailableSecret[];
  /**
   * The external MCP lines the runtime printed at boot: one per server, and
   * one per configured tool that did not reach the model. Present only when
   * external MCP servers are configured.
   */
  externalMcp?: string[];
  /** The code this runtime loaded at boot. */
  fingerprint?: CodeFingerprint;
  /** Open client connections, the asking one included. */
  clients?: number;
  /** Turns admitted and not yet settled, queued ones included. */
  inFlightTurns?: number;
  /**
   * The tool sandbox (BIT-662): `on` when srt's boot probe passed, `off`
   * with the reason otherwise, when commands take the prompting route.
   * Absent where no sandbox was booted (tests, in-process callers).
   */
  sandbox?: { state: "on" | "off"; backend: string; reason?: string };
  /**
   * The Dolt store's state, read by the probe at each call: absent where no
   * probe is wired, so an older posture reports nothing about the store.
   */
  store?: { state: StoreStatus["state"]; user?: string };
}

/** What the runtime is doing right now, read at each call. */
export interface RuntimeActivity {
  clients: number;
  inFlightTurns: number;
}

/** The engine posture `runtime/status` reports. */
export interface RuntimePosture {
  /** Loaded engine config; its fields win over the loose fallbacks below. */
  engineConfig?: Pick<
    WorkbenchConfig,
    | "defaultCompanionModel"
    | "permissionLevel"
    | "approvePaidDefault"
    | "trustWorkspaceInstructions"
    | "defaultSessionBudgetUsd"
    | "defaultPerCallBudgetUsd"
    | "defaultDailyBudgetUsd"
    | "defaultTurnBudgetUsd"
    | "defaultRunawayStallUsd"
    | "maxToolSteps"
    | "maxToolStepsCeiling"
  > &
    Partial<Pick<WorkbenchConfig, "codexReasoningEffort" | "stepExtension">>;
  defaultCompanionModel?: string | null;
  permissionLevel?: PermissionLevel;
  /** Whether the runtime was started via background autostart. */
  autostarted?: boolean;
  /** Secret pointers that failed to resolve when the runtime started. */
  unavailableSecrets?: readonly WorkbenchUnavailableSecret[];
  /** The boot's external MCP lines. */
  externalMcp?: readonly string[];
  /** The code this runtime loaded at boot. */
  fingerprint?: CodeFingerprint;
  /** Open clients and in-flight turns; absent where nothing counts them. */
  activity?: () => RuntimeActivity;
  /** The tool sandbox's status at boot. */
  sandboxStatus?: SandboxStatus;
  /**
   * The store's state at each `runtime/status`, run through the runtime's own
   * pool. Absent where there is no store to ask.
   */
  storeProbe?: () => Promise<StoreStatus>;
}

export interface RuntimeHandlerDeps extends RuntimePosture {
  loadModels: () => Promise<WorkbenchModel[]>;
  /** Invoked by `runtime/stop`; absent means shutdown is not configured. */
  onShutdown?: () => Promise<void> | void;
}

export const METHOD_CATALOG = [
  { id: "runtime/liveness", namespace: "runtime", kind: "read" },
  { id: "runtime/status", namespace: "runtime", kind: "read" },
  { id: "runtime/stop", namespace: "runtime", kind: "interactive" },
  { id: "surface/snapshot", namespace: "surface", kind: "read" },
  { id: "models/list", namespace: "models", kind: "read" },
  { id: "sessions/list", namespace: "sessions", kind: "read" },
  { id: "sessions/inspect", namespace: "sessions", kind: "read" },
  { id: "events/query", namespace: "events", kind: "read" },
  { id: "friction/post", namespace: "friction", kind: "interactive" },
  { id: "ideas/mark", namespace: "ideas", kind: "interactive" },
  { id: "ideas/list", namespace: "ideas", kind: "read" },
  { id: "ideas/get", namespace: "ideas", kind: "read" },
  { id: "packets/draft", namespace: "packets", kind: "interactive" },
  { id: "packets/list", namespace: "packets", kind: "read" },
  { id: "packets/get", namespace: "packets", kind: "read" },
  { id: "tools/list", namespace: "tools", kind: "read" },
  { id: "tools/inspect", namespace: "tools", kind: "read" },
  { id: "turn", namespace: "turn", kind: "interactive" },
  { id: "turn/cancel", namespace: "turn", kind: "interactive" },
  { id: "approvals/pending", namespace: "approvals", kind: "read" },
  { id: "approvals/answer", namespace: "approvals", kind: "interactive" },
  { id: "workers/list", namespace: "workers", kind: "read" },
] as const satisfies readonly WorkbenchMethodSummary[];

const METHOD_IDS = METHOD_CATALOG.map((method) => method.id);

function resolveDefaultTurnModel(
  models: WorkbenchModel[],
  defaultCompanionModel: string | null,
): WorkbenchDefaultTurnModel | null {
  try {
    const { selected, reason } = selectWorkbenchModel(
      models,
      {},
      defaultCompanionModel,
    );
    return {
      slug: selected.slug,
      displayName: selected.displayName,
      tier: selected.tier,
      local: isLocalWorkbenchModel(selected),
      reason,
    };
  } catch {
    try {
      const { selected, reason } = selectWorkbenchModel(models, {}, null);
      return {
        slug: selected.slug,
        displayName: selected.displayName,
        tier: selected.tier,
        local: isLocalWorkbenchModel(selected),
        reason,
      };
    } catch {
      // No routable bare-turn model (empty registry) — status must still answer.
      return null;
    }
  }
}

export function runtimeStatus(
  options: RuntimePosture,
  models: WorkbenchModel[],
  store?: StoreStatus,
): WorkbenchRuntimeStatus {
  const defaultCompanionModel = options.engineConfig?.defaultCompanionModel ??
    options.defaultCompanionModel ??
    null;
  return {
    transport: "uds",
    clearance: "loopback",
    methods: [...METHOD_IDS],
    methodCatalog: METHOD_CATALOG.map((method) => ({ ...method })),
    defaultCompanionModel,
    defaultTurnModel: resolveDefaultTurnModel(models, defaultCompanionModel),
    permissionLevel: options.engineConfig?.permissionLevel ??
      options.permissionLevel ??
      "strict",
    approvePaidDefault: options.engineConfig?.approvePaidDefault ?? false,
    trustWorkspaceInstructions:
      options.engineConfig?.trustWorkspaceInstructions ?? false,
    defaultSessionBudgetUsd: options.engineConfig?.defaultSessionBudgetUsd ??
      BUDGET_DEFAULTS.sessionLimitUsd,
    defaultPerCallBudgetUsd: options.engineConfig?.defaultPerCallBudgetUsd ??
      BUDGET_DEFAULTS.perCallLimitUsd,
    defaultDailyBudgetUsd: options.engineConfig?.defaultDailyBudgetUsd ??
      BUDGET_DEFAULTS.dailyLimitUsd,
    defaultTurnBudgetUsd: options.engineConfig?.defaultTurnBudgetUsd ??
      BUDGET_DEFAULTS.turnLimitUsd,
    defaultRunawayStallUsd: options.engineConfig?.defaultRunawayStallUsd ??
      BUDGET_DEFAULTS.runawayStallUsd,
    maxToolSteps: options.engineConfig?.maxToolSteps ??
      AGENT_DEFAULTS.maxToolSteps,
    maxToolStepsCeiling: options.engineConfig?.maxToolStepsCeiling ??
      AGENT_DEFAULTS.maxToolStepsCeiling,
    stepExtension: options.engineConfig?.stepExtension ??
      AGENT_DEFAULTS.stepExtension,
    codexReasoningEffort: options.engineConfig?.codexReasoningEffort ??
      "medium",
    // Locality counts use the same provider+loopback classification as
    // `models/list[].local` and the bare-turn route — never the tier label,
    // which is catalog metadata a mis-tiered row can get wrong.
    models: {
      total: models.length,
      local: models.filter(isLocalWorkbenchModel).length,
      hosted: models.filter((model) => !isLocalWorkbenchModel(model)).length,
    },
    ...(options.autostarted !== undefined
      ? { autostarted: options.autostarted }
      : {}),
    ...(options.unavailableSecrets?.length
      ? {
        unavailableSecrets: options.unavailableSecrets.map((secret) => ({
          ...secret,
        })),
      }
      : {}),
    ...(options.externalMcp?.length
      ? { externalMcp: [...options.externalMcp] }
      : {}),
    ...(options.fingerprint !== undefined
      ? { fingerprint: { ...options.fingerprint } }
      : {}),
    ...(options.activity !== undefined ? options.activity() : {}),
    ...(options.sandboxStatus !== undefined
      ? { sandbox: { ...options.sandboxStatus } }
      : {}),
    ...(store === undefined ? {} : { store: storePayload(store) }),
  };
}

/**
 * The store segment as `runtime/status` reports it: the state, and the
 * configured user or database it names.
 */
function storePayload(
  store: StoreStatus,
): {
  state: StoreStatus["state"];
  user?: string;
  userDefaulted?: true;
  database?: string;
} {
  if (store.state === "refused") {
    return {
      state: store.state,
      ...(store.user === undefined ? {} : { user: store.user }),
      ...(store.userDefaulted ? { userDefaulted: true as const } : {}),
    };
  }
  if (store.state === "no_database") {
    return { state: store.state, database: store.database };
  }
  return { state: store.state };
}

/**
 * Why a conditional stop (`ifSoleClient`) must not stop the runtime now, or
 * null when it may. The launcher asks for one to restart a stale autostarted
 * runtime; checking here, in the same step as the stop, closes the window in
 * which another client could connect between its probe and its stop.
 */
function soleClientRefusal(activity: RuntimeActivity | undefined): string | null {
  if (activity === undefined) return "this runtime does not count its clients";
  if (activity.clients > 1) return "another client is connected";
  if (activity.inFlightTurns > 0) return "a turn is in flight";
  return null;
}

export function buildRuntimeHandlers(deps: RuntimeHandlerDeps): RpcHandlers {
  return {
    "runtime/liveness": () => {
      return {
        status: "ok",
        transport: "uds",
        clearance: "loopback",
      };
    },

    "runtime/status": async () => {
      const models = await deps.loadModels();
      // The probe never rejects and races its query against a timer, so a
      // store that is down or refusing the login is reported rather than
      // awaited. No probe wired: no store segment at all.
      const store = deps.storeProbe === undefined
        ? undefined
        : await deps.storeProbe();
      return { runtime: runtimeStatus(deps, models, store) };
    },

    "runtime/stop": async (params) => {
      // `ifSoleClient: true` stops only when the asking client is the only
      // one and no turn runs; otherwise the stop is declined, not an error.
      if (asRecord(params).ifSoleClient === true) {
        const reason = soleClientRefusal(deps.activity?.());
        if (reason !== null) return { status: "declined", reason };
      }
      if (!deps.onShutdown) {
        throw new RpcError(
          RpcErrorCode.internalError,
          "runtime shutdown is not configured on this server",
        );
      }
      try {
        await deps.onShutdown();
      } catch (error) {
        throw new RpcError(
          RpcErrorCode.internalError,
          `runtime shutdown failed: ${summarizeError(error)}`,
        );
      }
      return {
        status: "stopping",
      };
    },
  };
}
