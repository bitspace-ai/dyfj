/**
 * The turn entry (specs/01-architecture.md §5.1): run a resolved turn under
 * its session's lock, rebuild the resumed conversation inside that lock, and
 * hand the runtime its boundary-resolved config and the transport's ports.
 * Every transport runs the identical turn with identical clearance, money and
 * audit behavior; there is exactly one copy of that orchestration, and this
 * is it. Request validation is in `turn-request.ts`; session ownership is in
 * `session-owner.ts`.
 */
import type {
  Approver,
  FrameSink,
  WorkbenchRuntimeInput,
  WorkbenchRuntimeResult,
} from "./runtime-types.ts";
import { buildConversationMessages } from "../context/mod.ts";
import {
  type CommandDefinition,
  REDACTED,
  redactsArgumentsById,
} from "../tools/mod.ts";
import {
  type CodexReasoningEffort,
  type Env,
  type OpenRouterConfig,
  type PermissionLevel,
  processEnv,
  resolveRuntimeEnvDefaults,
  type WorkbenchConfig,
} from "../config/mod.ts";
import {
  DomainError,
  type HistoryOmissionProjection,
  type WorkbenchAuthContext,
  type WorkbenchSessionEvent,
} from "../contract/mod.ts";
import type { SessionOwners, TurnTicket } from "./session-owner.ts";
import {
  type SessionToolHistory,
  WITHHELD_ARGUMENTS,
  withheldToolResult,
} from "./tool-history.ts";
import { paidEscalationVerdict, type ResolvedTurn } from "./turn-request.ts";

export type TurnRuntime = (
  input: WorkbenchRuntimeInput,
) => Promise<WorkbenchRuntimeResult>;

export type FetchSessionEvents = (
  input: { sessionId: string; asOf?: string },
) => Promise<WorkbenchSessionEvent[]>;

/**
 * Rebuild the resume context (prior turns as conversation messages). Called
 * INSIDE the session's turn lock so the prior-event read happens after all earlier
 * same-session turns have settled — keeping the read-modify-append atomic per
 * session.
 *
 * A successful result the log holds only as the redaction sentinel is
 * replayed from `toolHistory`, the in-memory copy of what the turn that ran
 * it added to the model's transcript, when this caller's clearance recorded
 * it. Otherwise
 * the model is told the output is not available (BIT-812): before this, the
 * rebuilt history replayed the bare sentinel and the model read it as output.
 * Any successful result that is exactly the sentinel counts, so sessions
 * recorded before the tool history existed get the line too.
 *
 * The arguments of a call to a command that declares whole-call redaction
 * (`redactsArgumentsById`) are handled the same way (BIT-818): the copy the
 * model sent is replayed from `toolHistory` when this caller's clearance
 * recorded it, and a redacting call with no saved arguments is replayed with
 * `WITHHELD_ARGUMENTS` rather than the sentinel. The decision is the
 * command's, never the value's: an ordinary command that legitimately
 * received the literal `"[redacted]"` replays it unchanged.
 */
async function buildResume(
  sessionId: string | undefined,
  fetchSessionEvents: FetchSessionEvents,
  toolHistory: SessionToolHistory | undefined,
): Promise<
  Partial<
    Pick<
      WorkbenchRuntimeInput,
      | "sessionId"
      | "conversationMessages"
      | "priorExternalSessionId"
      | "latestAgentResponse"
      | "historyOmission"
      | "turnCapDroppedMessages"
    >
  >
> {
  if (sessionId === undefined) return {};
  const priorEvents = await fetchSessionEvents({ sessionId });
  // The most recent external session this Workbench session ran against.
  // Carried as continuity evidence so a replacement native session can be
  // reported as succeeding a named predecessor rather than appearing from
  // nowhere.
  let priorExternalSessionId: string | undefined;
  let latestAgentResponse: WorkbenchRuntimeInput["latestAgentResponse"];
  for (const event of priorEvents) {
    if (event.eventType === "agent_response") {
      latestAgentResponse = {
        externalSessionId: event.runnerExternalSessionId,
        resumeDigest: event.runnerResumeDigest ?? null,
        content: event.content,
      };
    }
    if (event.runnerExternalSessionId !== null) {
      priorExternalSessionId = event.runnerExternalSessionId;
    }
  }
  let historyOmission: HistoryOmissionProjection | undefined;
  let turnCapDroppedMessages = 0;
  const conversationMessages = buildConversationMessages(priorEvents, {
    onOmission: (omission) => {
      historyOmission = omission;
    },
    onTurnCapDropped: (dropped) => {
      turnCapDroppedMessages = dropped;
    },
    replayToolResult: (event) =>
      event.toolIsError === true || event.toolResult !== REDACTED
        ? event.toolResult
        : toolHistory?.lookup(event.traceId, event.toolCallId) ??
          withheldToolResult(event.toolName),
    replayToolArguments: (event) =>
      // The turn's registry is built after this point, so the decision is the
      // id rule that mirrors `redactArguments` across the catalog. The
      // arguments are replaced whole rather than key by key, which would state
      // which one was sensitive.
      redactsArgumentsById(event.toolName)
        ? toolHistory?.lookupArguments(event.traceId, event.toolCallId) ??
          WITHHELD_ARGUMENTS
        : event.toolArguments,
  });
  return {
    sessionId,
    conversationMessages,
    latestAgentResponse,
    ...(historyOmission === undefined ? {} : { historyOmission }),
    ...(turnCapDroppedMessages === 0 ? {} : { turnCapDroppedMessages }),
    ...(priorExternalSessionId === undefined ? {} : { priorExternalSessionId }),
  };
}

export interface ExecuteTurnDeps {
  /** The engine's session owners; the turn runs under its session's lock. */
  owners: SessionOwners;
  /**
   * The turn's cancel signal, admitted by `owners` before the call so the
   * transport can route a cancel request to it. Absent, the turn cannot be
   * cancelled.
   */
  ticket?: TurnTicket;
  /** Where the boundary-resolved runtime defaults are read. */
  env?: Env;
  authContext: WorkbenchAuthContext;
  loopback: boolean;
  runRuntime: TurnRuntime;
  fetchSessionEvents: FetchSessionEvents;
  /**
   * The transport's frame sink. A transport's `onRuntimeEvent` may return a
   * promise (the UDS seam returns its notify), so the runtime can await
   * delivery where that matters (the fail-closed safety signals).
   */
  frames?: FrameSink;
  /**
   * The transport's approval handlers: the UDS transport supplies duplex
   * round-trips for tool approval, ACP permission options and spend checks;
   * HTTP omits them, so the runtime fails closed.
   * Paid escalation is not the transport's to answer: `executeTurn` decides
   * it from the transport's paid verdict.
   */
  approver?: Omit<Approver, "confirmPaidEscalation">;
  externalMcpCommands?: readonly CommandDefinition[];
  /**
   * Engine default companion model (config ~/.dyfj/config.toml / env), loaded
   * once at the boundary and applied when a turn specifies no model/tier/hint.
   */
  defaultCompanionModel?: string | null;
  /** Operator permission posture (config), loaded once at the boundary. */
  permissionLevel?: PermissionLevel;
  /** Standing paid posture (config), applied when the request omits opt-in. */
  approvePaidDefault?: boolean;
  /**
   * Standing operator elevation of workspace AGENTS.md instructions
   * (config, default off). Loopback only — remote transports never inherit.
   */
  trustWorkspaceInstructions?: boolean;
  /** Engine budget defaults (config), resolved once at the boundary. */
  defaultSessionBudgetUsd?: number;
  defaultPerCallBudgetUsd?: number;
  defaultDailyBudgetUsd?: number;
  defaultTurnBudgetUsd?: number;
  defaultRunawayStallUsd?: number;
  /** Maximum model↔tool loop steps in one turn (config), resolved once at the boundary. */
  maxToolSteps?: number;
  /** The highest tool-step limit a turn request may set (config). */
  maxToolStepsCeiling?: number;
  /** Whether a productive turn may step past its soft limit (config). */
  stepExtension?: boolean;
  /** The configured effort for a Codex ChatGPT turn that names none. */
  defaultCodexReasoningEffort?: CodexReasoningEffort;
  /** Configured idle limit in seconds for an interactive Codex ChatGPT session. */
  codexInteractiveIdleSeconds?: number;
  /** The operator's `[openrouter]` routing policy (config), resolved at the boundary. */
  openRouterConfig?: OpenRouterConfig;
  /** Proactive-compression token ceiling (config), resolved at the boundary. */
  compressionTriggerTokens?: number;
  /**
   * Expanded path to operator global instructions ([context]
   * operator_instructions / DYFJ_OPERATOR_INSTRUCTIONS), resolved at the
   * boundary. Loopback turns only — remote transports never inherit.
   */
  operatorInstructions?: string;
  /**
   * Expanded path to the operator's stable SSH agent socket for host-side
   * `remote_git` ([remote_git] ssh_auth_sock / DYFJ_REMOTE_GIT_SSH_AUTH_SOCK),
   * resolved at the boundary. Loopback turns only — remote callers never
   * inherit a host credential source.
   */
  remoteGitSshAuthSock?: string;
  codexOperatorContext?: boolean;
  codexPath?: "operator" | "minimal";
  codexExtraPath?: string[];
  codexEnvAllow?: string[];
  /**
   * Close the turn's idle external-agent handle before the session lock is
   * released. The server passes the ACP session map's `dropSession`. Absent
   * outside that composition, in which case a release request is a no-op.
   */
  releaseExternalAgentSession?: (sessionId: string) => Promise<void>;
}

/** Thread the loaded engine config into executeTurn deps. */
export function engineConfigToTurnDeps(
  config: Pick<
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
  > & Partial<
    Pick<
      WorkbenchConfig,
      "stepExtension" | "codexReasoningEffort" | "codexInteractiveIdleSeconds" | "codexOperatorContext" | "codexPath" | "codexExtraPath" | "codexEnvAllow" | "openRouterConfig" | "compressionTriggerTokens" | "operatorInstructions" | "remoteGitSshAuthSock"
    >
  >,
): Pick<
  ExecuteTurnDeps,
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
  | "stepExtension"
  | "defaultCodexReasoningEffort"
  | "codexInteractiveIdleSeconds"
  | "codexOperatorContext" | "codexPath" | "codexExtraPath" | "codexEnvAllow"
  | "openRouterConfig"
  | "compressionTriggerTokens"
  | "operatorInstructions"
  | "remoteGitSshAuthSock"
> {
  return {
    defaultCompanionModel: config.defaultCompanionModel,
    permissionLevel: config.permissionLevel,
    approvePaidDefault: config.approvePaidDefault,
    trustWorkspaceInstructions: config.trustWorkspaceInstructions,
    defaultSessionBudgetUsd: config.defaultSessionBudgetUsd,
    defaultPerCallBudgetUsd: config.defaultPerCallBudgetUsd,
    defaultDailyBudgetUsd: config.defaultDailyBudgetUsd,
    defaultTurnBudgetUsd: config.defaultTurnBudgetUsd,
    defaultRunawayStallUsd: config.defaultRunawayStallUsd,
    maxToolSteps: config.maxToolSteps,
    maxToolStepsCeiling: config.maxToolStepsCeiling,
    ...(config.stepExtension === undefined
      ? {}
      : { stepExtension: config.stepExtension }),
    ...(config.codexReasoningEffort
      ? { defaultCodexReasoningEffort: config.codexReasoningEffort }
      : {}),
    ...(config.codexPath === undefined ? {} : { codexPath: config.codexPath }),
    ...(config.codexExtraPath === undefined ? {} : { codexExtraPath: config.codexExtraPath }),
    ...(config.codexEnvAllow === undefined ? {} : { codexEnvAllow: config.codexEnvAllow }),
    ...(config.codexOperatorContext === undefined
      ? {}
      : { codexOperatorContext: config.codexOperatorContext }),
    ...(config.codexInteractiveIdleSeconds === undefined
      ? {}
      : { codexInteractiveIdleSeconds: config.codexInteractiveIdleSeconds }),
    ...(config.openRouterConfig === undefined ||
        config.openRouterConfig === null
      ? {}
      : { openRouterConfig: config.openRouterConfig }),
    ...(config.compressionTriggerTokens === null ||
        config.compressionTriggerTokens === undefined
      ? {}
      : { compressionTriggerTokens: config.compressionTriggerTokens }),
    ...(config.operatorInstructions === null ||
        config.operatorInstructions === undefined
      ? {}
      : { operatorInstructions: config.operatorInstructions }),
    ...(config.remoteGitSshAuthSock === null ||
        config.remoteGitSshAuthSock === undefined
      ? {}
      : { remoteGitSshAuthSock: config.remoteGitSshAuthSock }),
  };
}

/**
 * One operational stderr line per completed transport turn: routing and cost
 * facts only — no turn content, no memory or context-source names. Client
 * presentation belongs to clients; the receipt carries the full detail.
 */
export function formatTurnSummaryLine(result: WorkbenchRuntimeResult): string {
  if ("runner" in result) {
    return `[turn] session=${result.sessionId} runner=${result.runner.profile} protocol=${result.runner.protocol} cost_basis=${result.runner.costBasis}`;
  }
  const model = result.model?.slug ?? "unknown";
  const tokens = result.tokens
    ? `${result.tokens.input}in/${result.tokens.output}out`
    : "?";
  const cost = result.cost ? `$${result.cost.totalUsd.toFixed(6)}` : "$?";
  const paid = result.cost?.paidInferenceUsed ? "paid" : "local";
  return `[turn] session=${result.sessionId} model=${model} tokens=${tokens} cost=${cost} ${paid}`;
}

/**
 * Run a resolved turn: per-session lock (a new session's id is allocated at
 * admission) → resume reconstruction → env-derived runtime config → the
 * runtime, with the paid-escalation verdict bound to the
 * caller's transport + opt-in. Identical for every transport; the caller only
 * supplies the streaming/event callbacks and the auth context.
 */
export function executeTurn(
  resolved: ResolvedTurn,
  deps: ExecuteTurnDeps,
): Promise<WorkbenchRuntimeResult> {
  return deps.owners.runTurn(resolved.sessionId, async (sessionId) => {
    const resume = await buildResume(
      resolved.sessionId,
      deps.fetchSessionEvents,
      resolved.sessionId === undefined
        ? undefined
        : deps.owners.toolHistory(resolved.sessionId, deps.authContext),
    );
    // A turn that starts a new session runs under the id its owner was
    // registered with at admission; the runtime uses it rather than
    // generating one.
    const newSession = resolved.sessionId === undefined
      ? { newSessionId: sessionId }
      : {};
    let result: WorkbenchRuntimeResult | undefined;
    try {
      result = await runExecuteTurn(resolved, deps, {
        ...resume,
        ...newSession,
      });
      console.error(formatTurnSummaryLine(result));
      return result;
    } finally {
      if (
        resolved.releaseExternalAgentSession &&
        deps.releaseExternalAgentSession !== undefined
      ) {
        await releaseExternalAgentSession(
          deps.releaseExternalAgentSession,
          result,
          sessionId,
        );
      }
    }
  });
}

/**
 * Free the one-shot turn's idle external-agent handle. A turn that already
 * failed keeps that error: this runs from `finally`, and a throw here would
 * replace a pending exception only when we throw on purpose. A finished turn
 * that cannot release does not return its receipt over a live handle.
 */
async function releaseExternalAgentSession(
  release: (sessionId: string) => Promise<void>,
  result: WorkbenchRuntimeResult | undefined,
  sessionId: string,
): Promise<void> {
  try {
    await release(result?.sessionId ?? sessionId);
  } catch (error) {
    if (result === undefined) return;
    if (error instanceof DomainError) throw error;
    throw new DomainError(
      "the external-agent session did not release; restart the runtime " +
        "(`dyfj stop`, then start it), then retry",
    );
  }
}

function runExecuteTurn(
  resolved: ResolvedTurn,
  deps: ExecuteTurnDeps,
  resume:
    & Awaited<ReturnType<typeof buildResume>>
    & Pick<WorkbenchRuntimeInput, "newSessionId">,
): Promise<WorkbenchRuntimeResult> {
  return deps.runRuntime({
    ...resolved.runtimeInput,
    ...resume,
    ...(resolved.releaseExternalAgentSession
      ? { releaseExternalAgentSession: true }
      : {}),
    // The turn's cancel signal. Only a turn with a client turn id can be
    // cancelled by id, so only that turn reports its cancellation window
    // closing.
    ...(deps.ticket === undefined ? {} : {
      abortSignal: deps.ticket.signal,
      ...(resolved.runtimeInput.turnId === undefined
        ? {}
        : { cancellationWindow: deps.ticket }),
    }),
    // env-derived runtime config resolved at the boundary, not in the
    // core. A future headless driver supplies these from its own config.
    ...resolveRuntimeEnvDefaults(deps.env ?? processEnv),
    // engine default companion model, resolved once at the boundary from config
    defaultCompanionModel: deps.defaultCompanionModel,
    // workspace-instructions elevation: an explicit standing operator
    // decision (config, default off), honored for loopback turns only —
    // selecting a workspace alone never grants its AGENTS.md authority.
    trustWorkspaceInstructions: deps.loopback
      ? deps.trustWorkspaceInstructions ?? false
      : false,
    // operator permission posture, resolved once at the boundary from config
    permissionLevel: deps.permissionLevel,
    ...(deps.defaultCodexReasoningEffort === undefined
      ? {}
      : { defaultCodexReasoningEffort: deps.defaultCodexReasoningEffort }),
    ...(deps.codexPath === undefined ? {} : { codexPath: deps.codexPath }),
    ...(deps.codexExtraPath === undefined ? {} : { codexExtraPath: deps.codexExtraPath }),
    ...(deps.codexEnvAllow === undefined ? {} : { codexEnvAllow: deps.codexEnvAllow }),
    ...(deps.codexOperatorContext === undefined
      ? {}
      : { codexOperatorContext: deps.codexOperatorContext }),
    ...(deps.codexInteractiveIdleSeconds === undefined
      ? {}
      : { codexInteractiveIdleSeconds: deps.codexInteractiveIdleSeconds }),
    ...(deps.openRouterConfig === undefined
      ? {}
      : { openRouterConfig: deps.openRouterConfig }),
    ...(deps.compressionTriggerTokens === undefined
      ? {}
      : { compressionTriggerTokens: deps.compressionTriggerTokens }),
    // Operator global instructions: loopback turns only; remote callers never
    // inherit operator-local context files.
    ...(deps.loopback && deps.operatorInstructions !== undefined
      ? { operatorInstructions: deps.operatorInstructions }
      : {}),
    // The configured remote-git agent socket: loopback turns only, like the
    // other host credential sources.
    ...(deps.loopback && deps.remoteGitSshAuthSock !== undefined
      ? { remoteGitSshAuthSock: deps.remoteGitSshAuthSock }
      : {}),
    // config-file budget defaults override the env-only boundary resolver
    ...(deps.defaultSessionBudgetUsd !== undefined
      ? { defaultSessionBudgetUsd: deps.defaultSessionBudgetUsd }
      : {}),
    ...(deps.defaultPerCallBudgetUsd !== undefined
      ? { defaultPerCallBudgetUsd: deps.defaultPerCallBudgetUsd }
      : {}),
    ...(deps.defaultDailyBudgetUsd !== undefined
      ? { defaultDailyBudgetUsd: deps.defaultDailyBudgetUsd }
      : {}),
    ...(deps.defaultTurnBudgetUsd !== undefined
      ? { defaultTurnBudgetUsd: deps.defaultTurnBudgetUsd }
      : {}),
    ...(deps.defaultRunawayStallUsd !== undefined
      ? { defaultRunawayStallUsd: deps.defaultRunawayStallUsd }
      : {}),
    ...(deps.maxToolSteps !== undefined
      ? { maxToolSteps: deps.maxToolSteps }
      : {}),
    ...(deps.maxToolStepsCeiling !== undefined
      ? { maxToolStepsCeiling: deps.maxToolStepsCeiling }
      : {}),
    ...(deps.stepExtension === undefined
      ? {}
      : { stepExtension: deps.stepExtension }),
    // the request's own limit, checked against the ceiling at resolution. A
    // session's own number is a hard cap the operator chose, so it does not
    // extend on progress the way the configured default does.
    ...(resolved.maxToolSteps !== undefined
      ? {
        maxToolSteps: resolved.maxToolSteps,
        toolStepsOverride: true,
      }
      : {}),
    authContext: deps.authContext,
    frames: deps.frames,
    externalMcpCommands: deps.externalMcpCommands,
    approver: {
      // mutating tools, ACP permission options and spend checks go to the
      // transport's handlers; absent => fail closed.
      confirmToolApproval: deps.approver?.confirmToolApproval,
      confirmExternalAgentPermission: deps.approver
        ?.confirmExternalAgentPermission,
      confirmBudgetCeiling: deps.approver?.confirmBudgetCeiling,
      // paid inference is granted only to a loopback caller that
      // explicitly opted in this turn; remote callers are always denied.
      confirmPaidEscalation: () =>
        Promise.resolve(
          paidEscalationVerdict(deps.loopback, resolved.approvePaidInference),
        ),
    },
  });
}
