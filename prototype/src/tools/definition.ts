/**
 * The one tool shape: `CommandDefinition` and the types a command call, its
 * policy verdict and its invocation result are made of
 * (`specs/01-architecture.md` section 5.4). A provider sees a tool through its
 * projection (`ToolProjection`, which the provider tier types as
 * `WorkbenchToolDefinition`); nothing else defines a second tool shape.
 */

import type { ApprovalEnvelope } from "../config/approval-envelope.ts";

export type PrincipalType = "human" | "agent" | "service";
export type PolicyDecision = "allow" | "ask" | "deny";
export type CommandEffect =
  | "read.memory"
  | "read.external"
  | "read.filesystem"
  | "write.filesystem"
  | "write.external"
  | "run.checks"
  | "run.process"
  | "call.model.local"
  | "call.model.paid"
  | "emit.event";

// Type aliases (not interfaces) so these stay assignable to
// Record<string, unknown> tool-parameter contracts: TypeScript gives
// aliases an implicit index signature that interfaces do not get.
export type JsonSchemaObject = {
  type: "object";
  required?: string[];
  properties?: Record<string, JsonSchemaProperty>;
  additionalProperties?: boolean;
};

export type JsonSchemaProperty = {
  type?: "string" | "number" | "integer" | "boolean" | "object" | "array";
  /**
   * This property also accepts `null`, subject to its enum. The MCP sanitizer
   * sets this flag from an admitted scalar-plus-null type array; command
   * authors may also declare it directly. `standardInputSchema` removes the
   * flag for the provider projection, MCP call definition and bridge listing,
   * Typed properties use a type union; non-empty `anyOf` gains a null alternative.
   * A property without either admits null without an additional keyword.
   * Non-null values remain subject to the property's declared constraints.
   */
  nullable?: boolean;
  anyOf?: JsonSchemaProperty[];
  pattern?: string;
  description?: string;
  required?: string[];
  properties?: Record<string, JsonSchemaProperty>;
  additionalProperties?: boolean;
  items?: JsonSchemaProperty;
  maxItems?: number;
  /** Inclusive bounds for `integer` and `number` properties. */
  minimum?: number;
  maximum?: number;
  enum?: Array<string | number | boolean | null>;
  /**
   * Mark a payload-bearing argument (e.g. write_file `content`) sensitive: it is
   * replaced with a constant redaction sentinel before the tool-call event is
   * persisted — regardless of the runtime value's type — so the durable log and
   * session replay never retain the raw value (CWE-532).
   */
  redact?: boolean;
};

export interface PermissionEnvelope {
  effects: CommandEffect[];
  defaultDecision: PolicyDecision;
  resources: string[];
  // "recall": read-only egress to an operator-configured, fixed external memory
  // endpoint (the model picks the query, not the destination). Auto-allowed
  // without a per-call prompt — distinct from arbitrary "external" egress.
  network?: "none" | "local" | "external" | "configured-external" | "recall";
  filesystem?: "none" | "read" | "write";
  cost?: "none" | "local" | "paid";
}

export interface CommandCall {
  commandId: string;
  callId: string;
  caller: {
    principalId: string;
    principalType: PrincipalType;
  };
  arguments: Record<string, unknown>;
}

export interface CommandExecutionContext {
  authzBasis: string;
  /**
   * The supervisor instance a call allowed by the attested envelope is bound
   * to (BIT-736). A contained tool sends it with the command, and the
   * supervisor refuses it if another instance now serves.
   */
  binding?: string;
  traceId?: string;
  spanId?: string;
  traceFlags?: number;
  traceState?: string;
}

export interface CommandTraceContext {
  traceId: string;
  spanId: string;
  traceFlags: number;
  traceState?: string;
}

/**
 * The attestation of a contained tool's executor for one call (BIT-736;
 * `builtin/containment.ts` produces it).
 */
export type ContainmentVerdict =
  | {
    readonly status: "attested";
    readonly envelope: ApprovalEnvelope;
    /** The operator's grant names this envelope's policy digest. */
    readonly granted: boolean;
    /** Why the supervisor refused a grant that is present, if it did. */
    readonly grantRefusal?: string;
  }
  | { readonly status: "unattested"; readonly reason: string }
  /**
   * The tool's commands run under the srt sandbox, whose boot probe passed
   * (BIT-662; `builtin/srt-sandbox.ts`).
   */
  | { readonly status: "sandboxed"; readonly backend: string };

/** A tool's link to the executor it runs in. */
export interface Containment {
  /**
   * `linux-isolated`: the isolated machine's executor (BIT-736, frozen).
   * `srt`: the srt sandbox in this runtime (BIT-662).
   */
  readonly route: "linux-isolated" | "srt";
  /** Attest now. Never throws; a failure is `unattested`. */
  attest(): Promise<ContainmentVerdict>;
  /**
   * The deadline this call asks for, in ms, when the tool takes one. A
   * declared read of a model-supplied argument (README Section 1): it can
   * only turn an envelope allow into a prompt or a refusal, never the
   * reverse.
   */
  callTimeoutMs?(call: CommandCall): number | undefined;
  /**
   * The argument through which the model chooses the deadline, when the tool
   * has one (bash's `timeoutSec`). A call that sets it above the envelope's
   * deadline is refused with a reason the model can act on; a fixed deadline
   * above it asks instead (BIT-796).
   */
  readonly deadlineArgument?: string;
  /**
   * True when this call asks to run outside the sandbox (bash's
   * `unsandboxed`, BIT-662). A declared read of a model-supplied argument
   * (README Section 1) that can only turn an allow into a prompt or a
   * refusal: such a call asks unless an eligible mode has an operator-opted-in
   * session grant, and
   * is refused off loopback (`tools/policy.ts`).
   */
  escapesSandbox?(call: CommandCall): boolean;
  /**
   * Returns a widened sandbox capability name (such as `"loopback-pty"`,
   * BIT-1112) when a call asks to run inside the OS sandbox with an extra
   * capability beyond the default profile. Like `escapesSandbox`, this only
   * turns an allow into a prompt (grantable for the session) or a refusal.
   */
  sandboxCapability?(call: CommandCall): string | undefined;
  /**
   * True when the active sandbox supports the named widened capability on
   * this host/platform (BIT-1112). Absent or false fails closed in policy.
   */
  supportsSandboxCapability?(capability: string): boolean;
}

export interface CommandDefinition<TResult = unknown> {
  id: string;
  /** Names the tool in listings and, unless `approvalTitle` says otherwise, in the approval prompt. */
  title: string;
  description: string;
  inputSchema: JsonSchemaObject;
  permission: PermissionEnvelope;
  /**
   * The approval prompt's title for one call, when what the operator approves
   * depends on the arguments (bash shows the effective timeout). Called only
   * after the arguments have been validated. Absent, the prompt shows `title`.
   */
  approvalTitle?: (call: CommandCall) => string;
  /**
   * True when this call may run without a prompt because it only reads
   * (bash's read-only allowlist, BIT-707). Called after argument validation,
   * and only under the operator posture on loopback. It is one of the two
   * declared places where a permission check reads a model-supplied argument
   * (README Section 1); `Containment.callTimeoutMs` is the other. It must
   * fail closed: false whenever it is unsure.
   */
  readOnlyCall?: (call: CommandCall) => boolean;
  /**
   * Set when the tool runs its commands in the isolated machine's executor
   * (BIT-736). `invokeCommand` attests it before each call, and the policy
   * may then allow the call by the attested envelope instead of a prompt.
   * A contained tool declares no `readOnlyCall`: no shell parsing decides
   * anything on that route.
   */
  containment?: Containment;
  /**
   * The approval prompt may offer a session grant (BIT-707). By default the
   * grant matches the command id and every argument (or `grantArguments` when
   * set, or `["sandbox"]` for a widened sandbox capability under the operator
   * posture, BIT-1112) and is held in memory per session id.
   */
  grantable?: boolean;
  /** Modes eligible for an explicit operator opt-in to session grants. */
  sessionGrantModes?: readonly string[];
  /** Boot-validated command:mode entries opted in by the operator. */
  sessionGrantable?: readonly string[];
  /**
   * Argument names that scope a session grant on a `grantable` command
   * (for example `["child"]` on `dispatch/send`, BIT-907). When absent, a
   * session grant matches every argument on the call unless policy narrows a
   * widened sandbox capability grant (`["sandbox"]` under `operator`, BIT-1112).
   */
  grantArguments?: readonly string[];
  /**
   * Custom description of what answering `s` (session grant) covers for a
   * call whose session grant is wider than an exact-command match (BIT-1112).
   * Absent or returning `undefined`, the REPL displays its default
   * exact-command wording.
   */
  grantDescription?: (
    call: CommandCall,
    context?: { readonly permissionLevel?: string },
  ) => string | undefined;
  /**
   * Projects or enriches the arguments sent to the approval prompt when policy
   * decides `ask` (BIT-907). Called only after `precheck` passes and no session
   * grant matched. Absent, the prompt receives `call.arguments`.
   */
  approvalArguments?: (
    call: CommandCall,
  ) => Record<string, unknown> | Promise<Record<string, unknown>>;
  /**
   * Formats a successful `TResult` into the string placed on the model's tool
   * message and recorded in `tool_call.tool_result`, while preserving the
   * typed `TResult` on `invokeCommand` (BIT-907).
   */
  modelResult?: (result: unknown) => string;
  /**
   * A pre-flight check that runs before the approval prompt. When it returns
   * a non-null string, the engine treats the call as denied with that reason
   * and never shows the prompt. Returns `null` when the call may proceed to
   * the policy check and, if asked, the approval prompt.
   *
   * A returned reason is shown to the model and kept in the durable event as
   * written, so it must be the command's own path-free text; a thrown error's
   * message is reduced with `pathFreeReason` instead. The check is a point in
   * time: a refusal it detects raises no prompt, and the executor must still
   * re-check whatever can change while a prompt is open.
   */
  precheck?: (call: CommandCall) => Promise<string | null>;
  /**
   * Redact this command's RESULT from the durable tool_call event (the model
   * still receives it in-turn, and on the session's later turns from the
   * engine's in-memory tool history while the engine holds it). Set for tools whose output can carry secrets the
   * approver cannot pre-screen — e.g. bash printing env or file contents that
   * would otherwise persist into session/event history (CWE-532).
   */
  redactResult?: boolean;
  /** Redact schema-declared argument values; undeclared keys are omitted. */
  redactArguments?: boolean;
  /** Minimum transport clearance required before this command is registered. */
  minimumClearance?: "loopback" | "remote";
  /** Optional bounded public-safe event content for protocol-backed tools. */
  eventContent?: (
    isError: boolean,
    result: CommandInvocationResult,
  ) => string;
  /** OpenTelemetry span kind when this command crosses a protocol boundary. */
  spanKind?: "client" | "server" | "producer" | "consumer" | "internal";
  executor: (
    call: CommandCall,
    context: CommandExecutionContext,
  ) => Promise<TResult> | TResult;
}

/** A JSON Schema type name, spelled as standard JSON Schema spells it. */
export type StandardTypeName =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "object"
  | "array";

/**
 * A published property with no internal `nullable` flag. `type` may be a
 * scalar-plus-null union or the null alternative of a nullable `anyOf`.
 * Other extension keywords from `JsonSchemaProperty` remain available.
 */
export type StandardJsonSchemaProperty =
  & Omit<JsonSchemaProperty, "type" | "properties" | "items" | "anyOf" | "nullable">
  & {
    type?: StandardTypeName | "null" | [StandardTypeName, "null"];
    anyOf?: StandardJsonSchemaProperty[];
    properties?: Record<string, StandardJsonSchemaProperty>;
    items?: StandardJsonSchemaProperty;
  };

/** An input schema as an output boundary publishes it. */
export type StandardJsonSchemaObject = {
  type: "object";
  required?: string[];
  properties?: Record<string, StandardJsonSchemaProperty>;
  additionalProperties?: boolean;
};

/** What a provider is offered for one command: its name, prose and schema. */
export interface ToolProjection {
  name: string;
  description: string;
  parameters: StandardJsonSchemaObject;
}

export type CommandPolicyResult =
  | { decision: "allow"; authzBasis: string; reason?: undefined }
  | { decision: "ask"; authzBasis: string; reason?: string }
  | { decision: "deny"; authzBasis: string; reason: string };

export type CommandInvocationResult<TResult = unknown> =
  | {
    decision: "allow";
    authzBasis: string;
    isError: false;
    result: TResult;
  }
  | {
    decision: "allow";
    authzBasis: string;
    isError: true;
    reason: string;
    /**
     * The executor's operator-facing reason, scrubbed and capped, and
     * withheld when it echoes an argument value (`tools/failure-reason.ts`).
     * Absent when the executor gave none; the reason is then derived from
     * `reason`.
     */
    operatorReason?: string;
    /**
     * What every durable surface records for this failure: the event's
     * `tool_result` and `content`, the runtime log, the turn-end notice and
     * so the stored receipt. `invokeCommand` sets it on every error result,
     * from the redactor (`durableFailureReason`); `reason` stays on the model
     * path only. Upstream text is shown live, never recorded.
     */
    recordedReason?: string;
  }
  | {
    decision: "ask" | "deny";
    authzBasis: string;
    isError: true;
    reason: string;
    /** What durable surfaces record for this refusal (see the allow branch). */
    recordedReason?: string;
    /**
     * Set when a call that needed approval was not approved: the verdict
     * the runtime frame carries, so a client can render a refusal as one and
     * the loop can end tool use. Absent on every other result.
     */
    verdict?: "approval_denied";
  };

/** A mutating tool call awaiting operator approval. Serializable for the wire. */
export interface ToolApprovalRequest {
  commandId: string;
  callId: string;
  title: string;
  arguments: Record<string, unknown>;
  /**
   * True when the runtime offers a session grant (`s`) on this prompt
   * (BIT-707). When `grantDescription` is absent, the REPL displays its
   * default wording; when present, `grantDescription` states the custom
   * session scope (BIT-1112).
   */
  grantable?: boolean;
  /** Optional custom description for what `s` (session grant) covers. */
  grantDescription?: string;
}

export interface ToolApprovalVerdict {
  decision: "approve" | "deny";
  reason?: string;
  /** On an approval: also allow this call (or declared session scope) for the rest of the session. */
  scope?: "session";
  /**
   * True when the client confirmed rendering `ToolApprovalRequest.grantDescription`
   * before returning `scope: "session"` (BIT-1112). Older clients omit this,
   * keeping widened-scope prompts single-use instead of silently granting more
   * than the prompt described.
   */
  grantDescriptionDisplayed?: boolean;
  /**
   * Who gave the answer, for the decision record: `"operator"` when a person
   * answered, `"policy"` when the approver was unavailable and denied. Absent
   * means `"operator"` for an approve and `"policy"` for a deny.
   */
  source?: "operator" | "policy";
}

/**
 * One session's "allow for the rest of the session" grants, keyed by
 * `sessionGrantKey`. Owned by the engine's session owners; held in memory
 * only.
 */
export interface SessionGrants {
  has(key: string): boolean;
  add(key: string): void;
}

/**
 * Resolve an `ask` policy: the runtime injects a transport-specific approver
 * (UDS asks the operator over the duplex channel; HTTP has no such channel). The
 * default denies — fail-closed, like denyPaidEscalation — so a missing approver
 * never executes a mutation.
 */
export type ConfirmToolApproval = (
  request: ToolApprovalRequest,
  signal?: AbortSignal,
) => Promise<ToolApprovalVerdict>;

export class CommandExecutionError extends Error {
  /** What the model reads in place of a result. */
  public readonly publicReason: string;
  /**
   * A compact form of the reason for the operator's ✗ line, the runtime log
   * and the durable event, when it should differ from `publicReason`.
   * When `operatorReasonLabel` is set too, `invokeCommand` withholds it if it
   * echoes an argument value; otherwise it is only scrubbed and capped.
   */
  declare public readonly operatorReason?: string;
  /**
   * Set when `operatorReason` quotes text this code did not compose (an
   * upstream server's error): it then gets the echo check, and leads the
   * withheld line (`upstream error (text withheld: …)`). Absent, the operator
   * reason is fixed text and is only scrubbed and capped.
   */
  declare public readonly operatorReasonLabel?: string;
  /**
   * What durable surfaces (the runtime log, the event log, the stored
   * receipt) record instead of `operatorReason`, which is shown live only.
   * A reason quoting upstream text records a fixed line here.
   */
  declare public readonly recordedReason?: string;
  constructor(
    publicReason: string,
    options: {
      operatorReason?: string;
      operatorReasonLabel?: string;
      recordedReason?: string;
    } = {},
  ) {
    super(publicReason);
    this.publicReason = publicReason;
    this.name = "CommandExecutionError";
    for (
      const key of [
        "operatorReason",
        "operatorReasonLabel",
        "recordedReason",
      ] as const
    ) {
      if (options[key] !== undefined) {
        Object.defineProperty(this, key, {
          value: options[key],
          enumerable: true,
        });
      }
    }
  }
}
