/**
 * The permission decision contract: the types one decision request, result and
 * record are made of, whichever path makes the decision (native tool call,
 * bridged tool call, or an ACP permission request). Plain JSON-serializable
 * data and constants only: no I/O, no `node:` imports, no functions beyond the
 * declared pattern.
 *
 * These are shapes, not checks. The union on `outcome` below holds which fields
 * may appear on which outcome and which are required; everything else a comment
 * here calls required, ordered or fixed text is an obligation on whatever builds
 * the value, and no part of this file verifies one.
 *
 * Nothing builds a request, a result or a record from these types yet, so no
 * obligation here has a producer and no decision is recorded in this shape. The
 * four-argument cap on a command's declared scoping arguments and which
 * commands may offer a grant are requirements on the declaration validation and
 * the grant consumers still to be written, not on anything that exists; the
 * helper in `tools/policy-decision.ts` projects audit evidence only.
 *
 * This file is policy, and stays separate from `contract/decision.ts`, which
 * describes the model-judgment seam. Neither re-exports the other. The
 * deterministic mappings onto these types live in `tools/policy-decision.ts`
 * (they read the tool shape, so they are not a contract-layer concern).
 */

/** Bumped only by a change to this file that a stored record could not be read under. */
export const POLICY_DECISION_VERSION = 1 as const;

/** Where a decision was made. */
export type DecisionPoint = "tool_call" | "agent_permission";

/**
 * The normalized effect classes rules and classifiers reason about. Listed
 * least risky to most; that order is the sort order the record's effect list
 * uses (`operationEffects` in `tools/policy-decision.ts`), not a risk ranking
 * any decision reads.
 */
export type OperationEffect =
  | "read.local"
  | "read.external"
  | "write.local"
  | "write.external"
  | "call.model"
  | "run.process"
  | "run.unsandboxed"
  | "unknown";

export const OPERATION_EFFECTS: readonly OperationEffect[] = [
  "read.local",
  "read.external",
  "write.local",
  "write.external",
  "call.model",
  "run.process",
  "run.unsandboxed",
  "unknown",
];

/** Who declared the effects: the command's own envelope, or the external agent. */
export type EffectsSource = "command_declared" | "agent_declared";

export interface OperationActor {
  /** The caller: events.principal_id of the tool call. */
  readonly principalId: string;
  readonly principalType: "human" | "agent" | "service";
  readonly sessionId: string;
  /**
   * Set on a dispatched child. Grants are never looked up under it, and any
   * consumer that looks a grant up in the parent session has to keep that rule:
   * nothing here enforces it, and nothing reads this field yet.
   */
  readonly parentSessionId?: string;
  readonly route: "native" | "acp";
  /** e.g. "codex-chatgpt"; absent on native turns. */
  readonly runnerProfile?: string;
  readonly loopback: boolean;
  readonly posture: "strict" | "operator";
}

export interface OperationTarget {
  /**
   * The string the event's `resource` column gets, and the builder is what keeps
   * it equal: "command:<commandId>" for a tool call, "acp:<kind>" for an ACP
   * permission.
   */
  readonly resource: string;
  /** Tool calls only. */
  readonly commandId?: string;
  /** `mcp.<server>.<tool>` commands only. */
  readonly server?: string;
  readonly tool?: string;
  /** ACP permission requests only: the `terminalAcpToolKind` value, or its `"(not supplied)"` label. */
  readonly acpKind?: string;
}

/**
 * Identifier-shaped values only. A memo of what a scoping value is allowed to
 * look like; nothing in this file or in the mappings applies it to a
 * declaration.
 */
export const SCOPE_VALUE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,127}$/;
/**
 * Most scoping arguments one command may declare. A requirement on the
 * declaration validation still to be written, which is where a declared list
 * gets checked: nothing reads this constant today.
 */
export const MAX_SCOPE_ARGUMENTS = 4;

export interface OperationRequest {
  readonly version: typeof POLICY_DECISION_VERSION;
  /** ULID. */
  readonly requestId: string;
  readonly point: DecisionPoint;
  /** The tool call id, or the ACP permission ref ("acp-permission-3"). */
  readonly callId: string;
  readonly actor: OperationActor;
  /**
   * What the operation may reach, normalized. The builder must supply it sorted
   * by `OPERATION_EFFECTS` order with duplicates removed and never empty
   * (`["unknown"]` when nothing is known); `operationEffects` is the function
   * that does this for a command's declared envelope, and nothing in this file
   * checks the result.
   */
  readonly effects: readonly OperationEffect[];
  readonly effectsSource: EffectsSource;
  readonly target: OperationTarget;
  /**
   * sha256 hex of `canonicalJson` of the arguments (for an ACP request, of its
   * `rawInput`); `""` when `canonicalJson` refuses the value. `argumentsDigest`
   * produces it; the value is an obligation on the builder.
   */
  readonly argsDigest: string;
  /**
   * The declared scoping arguments that are present and match
   * `SCOPE_VALUE_PATTERN`, `{}` otherwise. `scopeValues` produces it.
   *
   * Partial audit evidence, not the arguments: only the names the command
   * declared appear, and a declared value that failed the pattern or was
   * inherited rather than supplied looks the same as one that was absent.
   */
  readonly scope: Readonly<Record<string, string>>;
}

export type DecisionOutcome = "allow" | "ask" | "deny";

/** What decided: a rule, an existing session grant, or the fall-through default. */
export type DecisionAuthority = "rule" | "grant" | "default";

export interface GrantScope {
  /**
   * exact_call: every argument (sessionGrantKey with no grantArguments).
   * arguments:  only the named arguments (grantArguments), values in `values`.
   * mode:       the operator opt-in for a gate mode ([approvals] session_grantable).
   *
   * Which fields a kind requires beyond `commandId`, `values` and `expires` is
   * not expressed by this type: an `exact_call` grant is expected to carry the
   * `argsDigest` it was made over, and that expectation is the producer's to
   * keep. Grant completeness, and which commands may offer a grant at all, are
   * settled by the slice that consumes grants, not here; the offering code
   * today (`tools/invoke.ts`) reads its own `grantable`, `grantArguments` and
   * `sessionGrantModes` declarations and never builds this type.
   */
  readonly kind: "exact_call" | "arguments" | "mode";
  readonly commandId: string;
  /**
   * The values a grant covers, in the same shape as `OperationRequest.scope`
   * (the producer builds it that way; the type only says it is string-valued).
   */
  readonly values: Readonly<Record<string, string>>;
  /** `exact_call` only, by the producer's obligation. */
  readonly argsDigest?: string;
  /** The existing grantScope() value: "contained:<digest>", "sandboxed:<backend>" or "operator-opt-in". */
  readonly containment?: string;
  /** v1 has one expiry, and this type allows no other value. */
  readonly expires: "session_end";
}

/**
 * What decided one outcome, and what follows from it. A discriminated union on
 * `outcome`, so a reader that has checked the outcome also knows whether a
 * fixed reason is there and whether a grant may be on offer:
 *
 * - `allow` carries no `grantOffer`: nobody is asked, so nothing is offered.
 * - `ask` is the only outcome that may carry `grantOffer`.
 * - `deny` always carries `reason`.
 *
 * The union is what holds those three: `reason` is a required `string` on
 * `deny`, and `grantOffer` is typed `never` on the other two, so the exclusion
 * holds for a value that reaches the type through a variable as well as for a
 * literal. What the union cannot hold is the content: "fixed text, never an
 * argument value" is a requirement on whatever builds the value.
 *
 * This is the projection into audit evidence, not the verdict a caller acts
 * on, and it carries no obligation. Acting on the result, offering the grant
 * and denying the call stay with the code that decides; nothing in this change
 * builds or reads one of these.
 */
export type DecisionResult =
  | (DecisionResultCommon & {
    readonly outcome: "allow";
    /** Never on `allow`: nobody is asked, so nothing is offered. */
    readonly grantOffer?: never;
  })
  | (DecisionResultCommon & {
    readonly outcome: "ask";
    /** Present when the prompt may offer a session grant. */
    readonly grantOffer?: GrantScope;
  })
  | (DecisionResultCommon & {
    readonly outcome: "deny";
    /** Required on deny: fixed text, never an argument value. */
    readonly reason: string;
    /** Never on `deny`: a denial offers nothing. */
    readonly grantOffer?: never;
  });

/** The fields every outcome carries. */
interface DecisionResultCommon {
  readonly requestId: string;
  readonly authority: DecisionAuthority;
  /** The authz_basis string, unchanged from today's values. */
  readonly basis: string;
  /**
   * A fixed string; never an argument value. Required on `deny`, where it is
   * the only thing a record says about why the call did not run. That the text
   * is fixed is the producer's obligation: the type checks only that a `deny`
   * carries a string.
   */
  readonly reason?: string;
}

export type DecisionResolution =
  /** Outcome was allow or deny; nobody was asked. */
  | { readonly kind: "none" }
  /** An approver was asked and answered. */
  | {
    readonly kind: "answered";
    readonly verdict: "approved" | "denied";
    /** "operator" when a person answered; "policy" when the approver was unavailable and denied. */
    readonly answeredBy: "operator" | "policy";
    /** Set when the operator approved with "for the rest of the session". */
    readonly grantCreated?: GrantScope;
  }
  /** The turn was cancelled while asking. */
  | { readonly kind: "cancelled" };

/** The `content` of a `policy_decision` event. */
export interface DecisionRecord {
  readonly version: typeof POLICY_DECISION_VERSION;
  readonly request: OperationRequest;
  readonly result: DecisionResult;
  readonly resolution: DecisionResolution;
  /** What happened: allow when the call ran (or the ACP option selected was an allow), deny otherwise. */
  readonly finalOutcome: "allow" | "deny";
  /**
   * The basis this decision ended on. For a tool call (`point: "tool_call"`) it
   * equals that call's `tool_call.authz_basis`, so the recorded event history
   * and the receipt key on the same string; keeping that equality is the
   * builder's obligation, and nothing here checks it. An ACP permission request
   * has no `tool_call` event to equal: its basis is the agent-permission value
   * this record carries, and how it is constructed is settled where that path
   * is recorded.
   */
  readonly finalBasis: string;
  readonly durationMs: number;
}
