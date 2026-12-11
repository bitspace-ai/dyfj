/**
 * The tool-call decision plan: one function that takes a command's policy
 * verdict and the session's grants and says what the call's decision is, in the
 * shape the rest of `invoke.ts` acts on.
 *
 * This is plumbing, not a record. It moves the session-grant computation that
 * used to sit inside `runApproved` into one place, so the call that asks, the
 * call that is allowed and the call that is refused all read the same plan —
 * and so a later change can record that plan without re-deriving it. Every basis
 * string, every outcome and every grant key it reports is the one the runtime
 * produced before this module existed. The grant an approval would *offer* is
 * new: evidence beside the key, prepared here so a later recorder has it. Where
 * that evidence cannot be produced the plan says so rather than throwing — a
 * planner that cannot describe a call must not be able to refuse it, because
 * nobody is asked before the planner runs and the operator could still answer.
 *
 * The plan is a decision point, not a decision: an `ask` becomes an `allow` or
 * a `deny` only once an approver answers (`runApproved`), and this module never
 * asks anyone or writes anything. The registry the plan read travels back on the
 * plan so the approval path writes an approved grant to that store rather than
 * to a second read of it; that field is live state, not evidence, and never
 * belongs to the contract form of a grant.
 */

import type {
  DecisionAuthority,
  DecisionOutcome,
  GrantScope,
} from "../contract/mod.ts";
import type {
  CommandCall,
  CommandDefinition,
  CommandPolicyResult,
  ContainmentVerdict,
  SessionGrants,
} from "./definition.ts";
import { type CommandPolicyContext, UNSANDBOXED_ASK_BASIS } from "./policy.ts";
import {
  argumentsDigest,
  authorityForBasis,
  scopeValues,
} from "./policy-decision.ts";

/**
 * The subset of the call's own arguments that a grant covers, read once: every
 * own key, or the declared `grantArguments` present, sorted because the key
 * compares them in sorted order.
 *
 * This is the legacy key's own selection expression, kept byte for byte, so a
 * call's key still covers exactly what it covered before. `Object.fromEntries`
 * defines own data properties, which is also what keeps a `__proto__` argument
 * an ordinary entry rather than the result's prototype.
 *
 * It exists as a named step because the plan needs the same values twice: once
 * inside the key, and once as the audit evidence offered beside it. Reading them
 * in one place means a second read of `call.arguments` cannot make the evidence
 * disagree with the key it is evidence for, and cannot throw where the first
 * read did not and so refuse a call the operator could still have answered.
 */
function selectedArguments(
  arguments_: Record<string, unknown>,
  grantArguments: readonly string[] | undefined,
): Record<string, unknown> {
  const keys = grantArguments === undefined
    ? Object.keys(arguments_).sort()
    : [...grantArguments].sort();
  return Object.fromEntries(
    keys.filter((key) => Object.hasOwn(arguments_, key)).map((key) => [
      key,
      arguments_[key],
    ]),
  );
}

/** The key string for one selection: the command id, the selected values, the scope. */
function grantKeyOf(
  commandId: string,
  args: Record<string, unknown>,
  scope: string | undefined,
): string {
  return JSON.stringify(
    scope === undefined ? [commandId, args] : [commandId, args, scope],
  );
}

/**
 * The key a session grant matches: the command id and every argument (or only
 * `grantArguments` when the command scopes grants to specific parameters), with
 * object keys sorted so argument order does not matter. Values must match
 * exactly, so `npm test` does not cover `npm test; rm x`.
 *
 * Bytes are unchanged from the flow that computed this inline in `invoke.ts`.
 * The planner does not call this: it captures the arguments once and reaches
 * the same string through `selectedArguments` and `grantKeyOf`, so the key and
 * the offer it reports cannot disagree about which values the call supplied.
 */
export function sessionGrantKey(
  call: CommandCall,
  scope?: string,
  grantArguments?: readonly string[],
): string {
  return grantKeyOf(
    call.commandId,
    selectedArguments(call.arguments, grantArguments),
    scope,
  );
}

/**
 * A contained command's session grants are scoped to the attested executor
 * policy they were made under, so a grant does not carry over to another
 * policy. An unattested contained call is never granted for the session: it
 * has no policy to scope the grant to. A sandboxed call's grant (one made
 * under the strict posture, BIT-662) is scoped to the sandbox backend. A
 * native command's key is unchanged.
 *
 * `null` is the unattested containment verdict's scope: a call that has no
 * scope to make a grant under, and so is never offered one.
 */
export function grantScope(
  verdict: ContainmentVerdict | undefined,
): string | undefined | null {
  if (verdict === undefined) return undefined;
  return verdict.status === "attested"
    ? `contained:${verdict.envelope.policyDigest}`
    : verdict.status === "sandboxed"
    ? `sandboxed:${verdict.backend}`
    : null;
}

/**
 * One tool call's decision before anyone is asked, in the terms the caller acts
 * on and a later change records.
 *
 * `outcome` is the plan's own verdict: `allow` and `deny` come straight from the
 * policy or from a session grant, and `ask` means the approver has yet to
 * answer. `basis` is the `authz_basis` string this stage produced, and
 * `authority` is what decided it (`authorityForBasis`), absent when the basis is
 * one the mapping does not classify.
 */
export interface ToolCallPlan {
  /** After the grant lookup: allow (by rule or grant), ask, or deny. */
  readonly outcome: DecisionOutcome;
  readonly authority: DecisionAuthority | undefined;
  /** The policy basis, or the session-grant basis when a grant matched. */
  readonly basis: string;
  readonly reason?: string;
  /** The key to offer and store when the operator approves for the session. */
  readonly grantKey?: string;
  /** True when a gate mode's operator opt-in is what makes this call grantable. */
  readonly optedIn: boolean;
  /** Contract form of `grantKey`, for the record. */
  readonly grantOffer?: GrantScope;
  /**
   * The live session registry this plan consulted, so the caller writes an
   * approved grant to the store this plan looked in. Not a record field and
   * never serialized: it is the one read of that store, handed back rather than
   * repeated after the approval await. Present only when the call is eligible
   * to be granted, so an ineligible call never touches the registry.
   */
  readonly grantRegistry?: SessionGrants;
}

/**
 * Plan one tool call's decision from the policy's verdict and this session's
 * grants.
 *
 * A policy `deny` or `allow` stands: neither consults a grant, and neither
 * offers one. An `ask` consults the session's grants under a key the command
 * must be eligible to be granted (`grantable`, or the operator's opt-in for one
 * of its gate modes), scoped to the containment the call runs under. A held key
 * makes it an `allow` on the grant's own basis; otherwise it stays an `ask` and
 * carries the key and the offer an approval would store.
 *
 * The one ask that is never granted for the session is the call that leaves the
 * sandbox: its basis is `UNSANDBOXED_ASK_BASIS`, and only an operator's opt-in
 * for an eligible mode covers it.
 *
 * `command.grantArguments` narrows both the key and the offer to the declared
 * arguments, so an approval covers later calls that match them and nothing else;
 * an undeclared list means the whole argument set must match.
 *
 * The selected argument values are read once, at the key, and only for a call
 * that could have a key: no registry, or no scope to grant under, means no
 * argument is read at all and nothing is offered. The same selection is what the
 * offer describes, so the evidence cannot disagree with the key it is evidence
 * for, and a value that throws on a second read cannot refuse a call the
 * operator could still have answered.
 */
export function planToolCallDecision(
  command: CommandDefinition,
  call: CommandCall,
  policy: CommandPolicyResult,
  containment: ContainmentVerdict | undefined,
  policyContext: CommandPolicyContext,
): ToolCallPlan {
  // Host execution needs both a declared eligible mode and the operator's
  // explicit opt-in. The opt-in permits an offer; it never creates a grant.
  const mode = call.arguments.mode;
  const optedIn = policyContext.loopback === true && typeof mode === "string" &&
    command.sessionGrantModes?.includes(mode) === true &&
    command.sessionGrantable?.includes(`${command.id}:${mode}`) === true;
  const grants: SessionGrants | undefined = optedIn ||
      (command.grantable === true && policy.authzBasis !== UNSANDBOXED_ASK_BASIS)
    ? policyContext.sessionGrants
    : undefined;
  const scope = optedIn ? "operator-opt-in" : grantScope(containment);
  // The arguments are read here, at the key, and only when there is a key to
  // build: an eligible call under a scope that admits one. A call with no
  // registry, or one whose containment has no scope to grant under, never
  // touches its argument values, exactly as before.
  //
  // One selection serves both the key and the offer beside it. Reading them
  // separately is what let a second read answer differently — a value that
  // changed between reads, or a getter that threw on the second where the first
  // succeeded — so the evidence could disagree with the key it is evidence for,
  // or planning could refuse a call the operator could still have answered.
  const selected = grants === undefined || scope === null
    ? undefined
    : selectedArguments(
      call.arguments,
      optedIn ? ["mode"] : command.grantArguments,
    );
  const grantKey = selected === undefined || scope === null
    ? undefined
    : grantKeyOf(command.id, selected, scope);

  if (policy.decision === "deny") {
    return {
      outcome: "deny",
      authority: authorityForBasis(policy.authzBasis),
      basis: policy.authzBasis,
      reason: policy.reason,
      optedIn,
    };
  }
  if (policy.decision === "allow") {
    return {
      outcome: "allow",
      authority: authorityForBasis(policy.authzBasis),
      basis: policy.authzBasis,
      optedIn,
    };
  }
  if (grantKey !== undefined && grants?.has(grantKey) === true) {
    // The operator allowed this exact call for the rest of the session.
    const basis = optedIn
      ? "policy:allow:operator-opt-in-session-grant"
      : "policy:allow:session-grant";
    return {
      outcome: "allow",
      authority: authorityForBasis(basis),
      basis,
      grantKey,
      optedIn,
      grantRegistry: grants,
    };
  }
  // `null` is the unattested verdict, which produces no key at all, so a key
  // here means the scope is a string or absent (a native command).
  // A key exists only where a selection does, so `selected` is the values the
  // key compares, not a second reading of them.
  const offer = selected === undefined || scope === null
    ? undefined
    : grantOfferOf(command, selected, scope, optedIn);
  return {
    outcome: "ask",
    authority: authorityForBasis(policy.authzBasis),
    basis: policy.authzBasis,
    reason: policy.reason,
    ...(grantKey === undefined ? {} : { grantKey }),
    optedIn,
    ...(offer === undefined ? {} : { grantOffer: offer }),
    // The registry travels with a key, because only a key can be stored. A call
    // that has no key to add has nothing to write it to.
    ...(grantKey === undefined || grants === undefined
      ? {}
      : { grantRegistry: grants }),
  };
}

/**
 * The contract form of an offered session grant: which arguments it covers
 * (`exact_call` digests them, `arguments` names them, `mode` is a gate mode's
 * opt-in), the values that scope it, and the containment it is made under.
 *
 * Built beside the key rather than from it, because the key is a comparison
 * token and this is evidence. Both read `selected`, the one capture the key was
 * built from, so the evidence cannot describe different values than the grant it
 * is evidence for. They are still not identical statements: `values` keeps only
 * those values that are strings matching `SCOPE_VALUE_PATTERN`, and
 * `exact_call`'s `argsDigest` is `""` when the canonical serializer cannot walk
 * them. Read the offer as the best available description of the grant, not as
 * proof of the call it covers; nothing here throws for arguments it cannot
 * digest, so an undescribable call still reaches the operator.
 */
function grantOfferOf(
  command: CommandDefinition,
  selected: Record<string, unknown>,
  scope: string | undefined,
  optedIn: boolean,
): GrantScope {
  const names = optedIn ? ["mode"] : command.grantArguments;
  const kind = optedIn
    ? "mode" as const
    : command.grantArguments === undefined
    ? "exact_call" as const
    : "arguments" as const;
  return {
    kind,
    commandId: command.id,
    values: scopeValues(selected, names),
    ...(kind === "exact_call" ? { argsDigest: argumentsDigest(selected) } : {}),
    ...(scope === undefined ? {} : { containment: scope }),
    expires: "session_end",
  };
}
