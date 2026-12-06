/**
 * Runtime contract: the plain-data half of a runtime turn.
 *
 * What a turn request carries, how its caller was authenticated, the lifecycle
 * events it emits, and the paid-escalation verdict. The engine's own runtime
 * input (`engine/native-runner.ts`) extends `WorkbenchRuntimeRequest` with the in-process
 * hooks and ports it needs (callbacks, tool registries, budget handlers);
 * those stay out of this module, because every type here must survive a
 * process seam as JSON (specs/01-architecture.md §10).
 */

import type {
  ExternalAgentTurnReceipt,
  HistoryOmissionProjection,
  SupersedingRetryStartedEvent,
  TurnAbortedEvent,
  UnparsedToolCallMarkupDetectedEvent,
} from "./turn.ts";

/** Which kind of turn the runtime runs. */
export type WorkbenchRuntimeMode = "ask" | "next-work" | "turn";

/** Explicit external-loop selection: run the turn through an ACP agent. */
export interface AcpRunnerSelection {
  kind: "acp";
  profile: "fixture" | "codex-chatgpt";
}

/**
 * Immutable lineage and launch pins recorded when a coordinator starts a child
 * session (`dispatch/start`, BIT-907). Plain JSON data shared across `tools/`,
 * `engine/`, and `server/`.
 */
export interface DispatchRecord {
  parentSessionId: string;
  depth: 1;
  label: string;
  model: string;
  effort: string | null;
  route: "native" | "acp";
  family: string | null;
  workspace: string;
  roots: readonly string[];
  taskSha256: string;
}

/**
 * How the caller of a runtime turn was identified and why the call was
 * permitted. Populated by transport layers (HTTP bearer auth); absent for
 * direct CLI invocation, which is authenticated by the local OS session.
 */
export interface WorkbenchAuthContext {
  transport: "loopback" | "remote";
  authnStatus: "authenticated" | "unauthenticated";
  authnMechanism: "local_user" | "api_key";
  authnIssuerRef: string;
  authzBasis: string;
}

/**
 * The plain-data fields of a runtime turn that every runner reads. Runners
 * extend this with the in-process hooks they consume; none of those hooks
 * belong here.
 */
export interface WorkbenchRuntimeRequest {
  mode: WorkbenchRuntimeMode;
  prompt: string;
  /** Explicit external-loop selection. When absent, the runtime selects native execution or ACP based on model routing. */
  runner?: AcpRunnerSelection;
  turnId?: string;
  authContext?: WorkbenchAuthContext;
  /**
   * Client-requested workspace root for the read-only file tools (e.g. the
   * directory the `dyfj` CLI was invoked in). Honored only for a loopback
   * operator — see workspaceRootForTransport. Absent => the server default
   * (DYFJ_ROOT or the server's cwd).
   */
  workspaceRoot?: string;
  /**
   * Extra roots the session may use beside its workspace (`--add-dir`),
   * as the client sent them. Honored only for a loopback operator, like
   * `workspaceRoot`, and only after the runtime admits each one
   * (`tools/builtin/additional-roots.ts`). Not stored on the session row:
   * the client sends them on every turn.
   */
  additionalRoots?: readonly AdditionalRootRequest[];
  /**
   * Standing operator elevation of the workspace's AGENTS.md into the
   * system prompt (engine config, default off; loopback only — resolved at
   * the transport boundary). Without it, no workspace instructions are
   * loaded or injected at all: selecting a workspace is not a trust
   * decision, setting this posture is.
   */
  trustWorkspaceInstructions?: boolean;
  /**
   * Resume an existing session: events append to this id and the session
   * row is updated rather than created. Omit for a fresh session.
   */
  sessionId?: string;
  /**
   * The id of the new session this turn starts, allocated when the turn was
   * admitted so its session owner could be registered under it. Used only
   * when `sessionId` is absent; absent too, the runtime generates one.
   */
  newSessionId?: string;
  /** Immutable-event omission facts computed by the resume projection. */
  historyOmission?: HistoryOmissionProjection;
  /**
   * Number of prior messages dropped by `buildConversationMessages`'s turn cap
   * before `conversationMessages` reached the runtime.
   */
  turnCapDroppedMessages?: number;
  /**
   * Last runner-reported external session id recorded for this Workbench
   * session, assembled by the caller from prior events. Continuity evidence
   * only: it identifies the native session a replacement turn succeeds, and
   * never grants access to it.
   */
  priorExternalSessionId?: string;
  latestAgentResponse?: {
    externalSessionId: string | null;
    resumeDigest: string | null;
    content: string | null;
  };
  /**
   * Principal identity recorded on this turn's events. Lifted to the boundary
   * : entrypoints resolve it from DYFJ_PRINCIPAL_ID / USER via
   * resolveRuntimeEnvDefaults(); the core reads only this field (default
   * "user"), never the environment. A headless driver supplies its own.
   */
  principalId?: string;
  /**
   * Server/workspace root the read-only file tools fall back to when no loopback
   * workspace is bound. Lifted to the boundary: entrypoints pass
   * DYFJ_ROOT; the core falls back to the process working directory when this
   * is absent.
   */
  rootOverride?: string;
  /**
   * Whether the caller asked for this turn's external-agent session to be
   * released when the turn ends (one-shot turn).
   */
  releaseExternalAgentSession?: boolean;
}

/** The most extra roots one turn may ask for. */
export const MAX_ADDITIONAL_ROOTS = 16;

/** One extra root a turn asks for: an absolute path, read-write or read-only. */
export interface AdditionalRootRequest {
  path: string;
  readOnly: boolean;
}

/**
 * An extra root the runtime admitted: its canonical path, the short name the
 * native file tools address it by, and whether it is read-only.
 */
export interface AdmittedAdditionalRoot {
  name: string;
  path: string;
  readOnly: boolean;
}

/**
 * The extra roots a caller on `transport` may ask for: all of them for a
 * loopback operator, none for anyone else (see `workspaceRootForTransport`).
 */
export function additionalRootsForTransport(
  requested: readonly AdditionalRootRequest[] | undefined,
  transport: WorkbenchAuthContext["transport"],
): readonly AdditionalRootRequest[] {
  return transport === "loopback" ? requested ?? [] : [];
}

/**
 * Whether a caller on `transport` has the operator's clearance: the local
 * operator on loopback, and no one else. A missing or unknown transport has
 * none. Only a caller with it gets the full memory corpus (`memoryClearanceFor`
 * gives anyone else the client-safe and public rows alone) or the `dyfj dev`
 * boot-failure block (`applyDevBootFailure`).
 */
export function hasOperatorClearance(transport: unknown): boolean {
  return transport === "loopback";
}

/**
 * Decide whether to honor a client-requested workspace root for the read-only
 * file tools. Only a loopback operator — who already has full local file access,
 * since the server runs as them — may steer the root to their own working
 * directory. A remote or shared consumer (even with the bearer key) is pinned to
 * the server default, so a crafted `workspace` can never aim the file tools at
 * arbitrary host paths. Returns the requested root for a loopback caller (or
 * undefined when none was sent), and undefined for any non-loopback transport.
 */
export function workspaceRootForTransport(
  requested: string | undefined,
  transport: WorkbenchAuthContext["transport"],
): string | undefined {
  return transport === "loopback" ? requested : undefined;
}

/**
 * Verdict returned by a paid-inference consent handler. A structured
 * value, not a throw, so a driver can express the third state — escalate — that
 * void/throw could not: the driver can't decide and an out-of-band operator
 * must. `approve` proceeds; `deny` and `escalate` both stop the turn.
 */
export type PaidEscalationVerdict =
  | { decision: "approve" }
  | { decision: "deny"; reason?: string }
  | { decision: "escalate"; reason?: string };

export type LengthStopClassification =
  | "output_budget_exhausted"
  | "context_overflow";

export type LengthRecoveryOutcome =
  | "recovered"
  | "still_truncated"
  | "retry_refused_budget"
  /** The adapter cannot run a transcript retry (modelSupportsTranscriptRetry). */
  | "retry_unsupported"
  /**
   * Both the output cap and the context window bound this stop: the
   * continuation (original transcript + partial answer + nudge) no longer fits
   * the window, so retrying would be a doomed over-window call. The capped
   * partial is delivered instead. Upgrade site for a future compressor:
   * compress-then-continue when both limits bind.
   */
  | "retry_would_overflow"
  /** The recovery hook or the retry call threw; the error surfaces after this. */
  | "retry_errored"
  | "overflow_failed";

/**
 * Why elder turns were compressed: ahead of the first call at ~50% of the
 * window, on a length stop that overflowed, or because a request would not
 * fit the window before it was sent.
 */
export type ContextCompressionTrigger =
  | "proactive"
  | "context_overflow"
  | "request_fit";

export type ContinuityReconstructionReason =
  | "durable_resume_failed"
  | "agent_settings_changed"
  | "idle_limit"
  | "capacity"
  | "agent_session_failed"
  | "released"
  | "not_held";

export type WorkbenchRuntimeEvent =
  | { type: "sessionStart"; sessionId: string; traceId: string; mode: string }
  | { type: "inputReceived"; sessionId: string; promptLength: number }
  | {
    type: "contextBuilt";
    sessionId: string;
    sourceCount: number;
    profile?: unknown;
  }
  | {
    type: "modelSelected";
    sessionId: string;
    modelSlug: string;
    tier: 0 | 1 | 2;
    reason: string;
  }
  | {
    type: "beforeProviderRequest";
    sessionId: string;
    modelSlug: string;
    estimatedInputCount: number;
  }
  | {
    type: "afterProviderResponse";
    sessionId: string;
    modelSlug: string;
    inputCount: number;
    outputCount: number;
    totalMs?: number;
  }
  | {
    type: "toolStepStarted";
    sessionId: string;
    step: number;
    toolCallCount: number;
  }
  | {
    /** The tool-step limit was reached; a no-tools handoff call is attempted next. */
    type: "toolStepLimitReached";
    sessionId: string;
    /** The effective limit the turn reached, after any extension. */
    maxSteps: number;
    /** The configured soft limit, before any extension; absent from an older runtime. */
    softLimit?: number;
    /** Why the step budget stopped the turn; absent from an older runtime. */
    reason?: string;
  }
  | {
    /**
     * The turn's soft step limit was raised because the step made forward
     * progress. Emitted once per extension.
     */
    type: "stepBudgetExtended";
    sessionId: string;
    /** The effective limit before this extension. */
    from: number;
    /** The effective limit after it. */
    to: number;
    softLimit: number;
    ceiling: number;
    step: number;
  }
  | {
    /** The step budget stopped the turn: a stall, the ceiling, or spent spend. */
    type: "stepBudgetStopped";
    sessionId: string;
    reason: string;
    effectiveLimit: number;
    softLimit: number;
    ceiling: number;
    step: number;
  }
  | {
    /**
     * How the turn left its handoff: "model" when the handoff call answered,
     * "notice" when it failed and the turn's text is the runtime's notice of
     * its last tool calls.
     */
    type: "toolStepLimitHandoff";
    sessionId: string;
    maxSteps: number;
    source: "model" | "notice";
  }
  | {
    type: "toolCallStarted";
    sessionId: string;
    commandId: string;
    callId: string;
    /**
     * What the call acts on, for the operator: the first string argument the
     * durable tool_call event keeps (a path, a pattern, a command), one line,
     * at most 120 bytes. Absent when the command redacts every argument or
     * no such value exists. Repeated on the matching toolCallCompleted.
     */
    subject?: string;
  }
  | {
    type: "toolCallCompleted";
    sessionId: string;
    commandId: string;
    callId: string;
    isError: boolean;
    durationMs: number;
    /**
     * Why a failed call failed, for the operator: one line, at most 160
     * bytes, with the call's argument values masked out and credential-shaped
     * text scrubbed. Present on a failed call that ran; absent on success
     * and on a call that was not approved.
     */
    failureReason?: string;
    /**
     * On a call that ran without a tool error: the exit status line of a
     * command (`exit 1`, `exit by signal SIGTERM`, a timeout), or the
     * `error: …` line a tool replied with, reduced as the durable log reduces
     * a failure reason. Either is output the model reads, not a failed call,
     * so isError stays false; this is what lets a client show it.
     */
    resultStatus?: string;
    subject?: string;
    errorName?: string;
    errorMessage?: string;
    /**
     * Present when the call did not run because it was not approved. A
     * client renders that as a refusal, not as a failed command; the duration
     * is then the approval wait, not execution.
     */
    verdict?: "approval_denied";
  }
  | {
    /** Bounded, content-free protocol evidence for one external recall connection. */
    type: "memoryRecallNegotiated";
    sessionId: string;
    era: "modern" | "legacy";
    revision: string;
    server?: { name: string; version: string };
    extensions: string[];
  }
  | {
    /**
     * A provider call stopped with stopReason "length", classified from the
     * catalog limits + reported usage. severity is "warn" for output-budget
     * exhaustion (a bounded retry follows) and "error" for context overflow
     * (the turn is about to fail unless a recovery hook supplies a plan).
     */
    type: "lengthStopDetected";
    sessionId: string;
    modelSlug: string;
    classification: LengthStopClassification;
    severity: "warn" | "error";
    inputTokens: number;
    outputTokens: number;
    contextWindow?: number;
    maxOutputTokens?: number;
  }
  /**
   * A superseding retry is starting: everything streamed for this turn so far
   * is stale and the retry's answer replaces it. Shape pinned in the wire
   * contract (turn.ts) because streaming clients must act on it —
   * reset the rendered buffer — not merely display it.
   */
  | SupersedingRetryStartedEvent
  | TurnAbortedEvent
  | UnparsedToolCallMarkupDetectedEvent
  | {
    /** Terminal outcome of length recovery for one provider call. */
    type: "lengthRecoveryFinished";
    sessionId: string;
    modelSlug: string;
    outcome: LengthRecoveryOutcome;
    retriesUsed: number;
  }
  | {
    /**
     * Elder conversation turns were compressed into a named-section summary
     * (proactively at ~50% of the window, or reactively on overflow recovery).
     * Surfaced so compression is never invisible context surgery.
     */
    type: "contextCompressed";
    sessionId: string;
    compressorModelSlug: string;
    trigger: ContextCompressionTrigger;
    turnsCompressed: number;
    tokensBeforeEstimate: number;
    tokensAfterEstimate: number;
  }
  | {
    /**
     * A tool result was cut to its share of the window remaining for the
     * turn before it joined the transcript. The model sees a marker in its
     * place; the durable tool_call event keeps the full result.
     */
    type: "toolResultTrimmed";
    sessionId: string;
    commandId: string;
    callId: string;
    contextWindow: number;
    keptChars: number;
    totalChars: number;
  }
  | {
    /**
     * A request that would not fit the model's context window was made to
     * fit before it was sent: earlier tool results shrunk to a marker,
     * elder turns compressed, or both. `provider_rejected` means the
     * provider refused the request the estimate had passed, and the refit
     * is sized by the counts it reported.
     */
    type: "contextFitted";
    sessionId: string;
    modelSlug: string;
    contextWindow: number;
    budgetTokens: number;
    estimatedTokensBefore: number;
    estimatedTokensAfter: number;
    trimmedToolResults: number;
    compressed: boolean;
    trigger: "before_send" | "provider_rejected";
  }
  | { type: "turnCompleted"; sessionId: string; traceId: string }
  | {
    type: "turnFailed";
    sessionId: string;
    traceId: string;
    errorName?: string;
    errorMessage: string;
  }
  | {
    /**
     * Ephemeral ACP reasoning/tool status for the interactive spinner.
     * Thought activity never carries raw model text. Not written to
     * durable session history.
     */
    type: "agentProgress";
    sessionId: string;
    /** Stable call identity, at most 128 UTF-8 bytes; oversized IDs are omitted. */
    toolCallId?: string;
    /** At most 128 UTF-8 bytes, with a trailing ellipsis on a cut. */
    toolKind?: string;
    /** Display-only input: sanitized, at most 240 bytes including any ellipsis. */
    input?: string;
    cwd?: string;
    /** First three paths, each at most 240 bytes including any ellipsis. */
    locations?: string[];
    inputWithheld?: boolean;
    /** Whole display plan: at most 20 steps, each content at most 160 UTF-8 bytes. */
    plan?: { steps: { content: string; status: "pending" | "in_progress" | "completed" }[]; stepsOmitted?: number };
    /** At most five paths (240 bytes each) and forty signed lines (200 bytes each). */
    fileChanges?: {
      files: {
        path: string;
        change: "add" | "delete" | "update";
        added: number;
        removed: number;
        lines?: string[];
        linesOmitted?: number;
        withheld?: true;
      }[];
      filesOmitted?: number;
    };
    kind: "thought" | "tool_call" | "plan";
    title?: string;
    name?: string;
    status?: string;
  }
  | {
    /**
     * Operator-only notice emitted to a coordinator session when one of its
     * dispatched child sessions parks on a tool/permission/spend approval
     * (BIT-907). Carries no prompt content, option ids, or approval handle,
     * and never enters the coordinator model's transcript.
     */
    type: "childApprovalParked";
    sessionId: string;
    childSessionId: string;
    label: string;
  }
  | {
    /**
     * Operator-only notice emitted to a coordinator session when one of its
     * dispatched child sessions settles (`idle`, `failed`, or `cancelled`)
     * (BIT-1046). Carries structured state metadata only — never raw child
     * output, error text, or workspace paths. The event itself is not added to
     * the coordinator transcript; if the operator runs `/workers collect` or
     * `/workers watch`, only its validated label and state are placed in the
     * follow-up turn prompt.
     */
    type: "childSettled";
    sessionId: string;
    childSessionId: string;
    label: string;
    state: "idle" | "failed" | "cancelled";
  }
  | {
    /**
     * Operator-only notice emitted once on a reconstructed external-agent turn
     * after the rebuilt transcript prompt is prepared and before it is sent to
     * the agent (BIT-924). Carries codes and counts only.
     */
    type: "continuityReconstructing";
    sessionId: string;
    reason: ContinuityReconstructionReason;
    priorMessagesProjected: number;
    priorMessagesLeftOut: number;
  };

export type ExternalAgentWorkbenchRuntimeResult = ExternalAgentTurnReceipt;
