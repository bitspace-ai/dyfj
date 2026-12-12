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
 * new: evidence beside the key, prepared here for a later recorder. Audit
 * evidence is not authority, and nothing here throws for a value it cannot
 * describe: the operator could still answer.
 *
 * The plan is a decision point, not a decision: an `ask` becomes an `allow` or
 * a `deny` only once an approver answers (`runApproved`), and this module never
 * asks anyone or writes anything. The registry the plan read travels back on the
 * plan so the approval path writes an approved grant to that store; that field
 * is live state, not evidence, and has no part in the contract form of a grant.
 */

import type {
  DecisionAuthority,
  DecisionOutcome,
  GrantScope,
} from "../contract/mod.ts";
import { MAX_CANONICAL_JSON_CHARACTERS } from "../kernel/canonical-json.ts";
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
 * The subset of the call's own arguments that a grant covers: every own key, or
 * the declared `grantArguments` present, sorted because the key compares them in
 * sorted order.
 *
 * This is the legacy key's own selection expression, kept byte for byte, so a
 * call's key still covers exactly what it covered before. `Object.fromEntries`
 * defines own data properties, which is also what keeps a `__proto__` argument
 * an ordinary entry rather than the result's prototype.
 *
 * The reads of `call.arguments` - which key set, which names are present, which
 * values - happen where main made them, in main's order and count. The offer's
 * values come back out of the render this selection is serialized in, never
 * from a second read of the call.
 */
function selectedArguments(
  call: CommandCall,
  names: readonly string[] | undefined,
): Record<string, unknown> {
  const keys = names === undefined
    ? Object.keys(call.arguments).sort()
    : names;
  return Object.fromEntries(
    keys.filter((key) => Object.hasOwn(call.arguments, key)).map((key) => [
      key,
      call.arguments[key],
    ]),
  );
}

/**
 * One rendered grant tuple, split into the parts the rest of planning reads.
 *
 * `key` is the comparison token, rendered once by the original expression. The
 * other two are taken from that one render: `argsSlot` is element 1 exactly as
 * the array rendered it, and `names` is the one snapshot of the scoping names
 * the selection and the offer both read.
 */
interface RenderedGrant {
  readonly key: string;
  /**
   * The call's id, read at the render and carried for the offer beside the key,
   * so the two statements name the call the one read saw. Planning's own
   * evidence reuses this value; `invoke.ts` reads the call's id again for the
   * prompt and the refusal, as it did before.
   */
  readonly commandId: string;
  /** Element 1's own text: `"1"`, `null`, `{...}`. */
  readonly argsSlot: string;
  /** The snapshot of scoping names, `undefined` for an unscoped exact call. */
  readonly names: readonly string[] | undefined;
}

/**
 * Render the grant tuple once and take everything derived from it out of that
 * one render.
 *
 * The tuple is rendered by `JSON.stringify` itself rather than by reassembling
 * its element text by hand: an array renders each element in its own right, so
 * a value whose `toJSON` declines to answer is `null` in element 1, where
 * `JSON.stringify` of that value at the root would return JavaScript
 * `undefined` rather than any text. The key the runtime matches has always been
 * the array, so the array is what this renders, and element 1's slot is what the
 * evidence describes - the value the key actually compared, not a second
 * rendering of it that could differ.
 *
 * Element 1's text is recovered from the rendered array, not from a second
 * serialization. The tuple is `<quoted command id>,<slot>` or
 * `<quoted command id>,<slot>,<quoted scope>` inside its brackets, so the slot
 * begins after the first comma and ends at the closing bracket, or at the last
 * comma before the scope's own text.
 *
 * The scoping declaration is read here, once, and its names copied: the
 * selection and the offer both read that copy. The call's id is read here too,
 * after the selection and before the serialization, which is where main's
 * `JSON.stringify([call.commandId, ...])` read it; the offer reuses that value.
 * Duplicate declared names are still read once per occurrence, a shared nested
 * object still has its accessors evaluated once per occurrence, and
 * `invoke.ts` still reads the call's id again for the prompt.
 */
function renderGrant(
  call: CommandCall,
  declared: readonly string[] | undefined,
  optedIn: boolean,
  scope: string | undefined,
): RenderedGrant {
  // Main's `[...grantArguments].sort()`: the declaration's names are copied and
  // sorted once, here, and that one snapshot is what the selection and the
  // offer's values both read.
  const names = optedIn
    ? ["mode"] as readonly string[]
    : declared === undefined
    ? undefined
    : [...declared].sort();
  const selection = selectedArguments(call, names);
  // Main read the call's id here: after the selection was built, inside the
  // tuple it serialized. Reading it once at this point keeps that order, and the
  // offer beside the key reuses this value rather than reading the property
  // again.
  const commandId = call.commandId;
  const idText = JSON.stringify(commandId);
  const scopeText = scope === undefined ? undefined : JSON.stringify(scope);
  const key = JSON.stringify(
    scope === undefined
      ? [commandId, selection]
      : [commandId, selection, scope],
  );
  const start = idText.length + 2;
  const end = scopeText === undefined
    ? key.length - 1
    : key.length - (scopeText.length + 2);
  return { key, commandId, argsSlot: key.slice(start, end), names };
}

/**
 * Element 1's value, or its own text when that text is not JSON.
 *
 * A rendered tuple is always valid JSON, so the fallback is for the caller that
 * reads a slot on its own; it exists so a malformed slot is evidence about a
 * value rather than a throw before the operator is asked.
 */
function parseSlot(argsSlot: string): unknown {
  try {
    return JSON.parse(argsSlot);
  } catch {
    return argsSlot;
  }
}

/**
 * Whether a rendered slot's quoted text alone is already past the canonical
 * character budget, and so cannot be canonically serialized however it parses.
 *
 * The bound counts decoded UTF-16 code units inside the slot's quoted strings.
 * A literal character is one, and so is an escape sequence: `\uXXXX` is six
 * characters of text for one code unit, and every other escape is two for one.
 * `canonicalJson` writes at least one character per code unit, whether as a key
 * or as a value, so a slot whose strings alone exceed the budget is refused by
 * the serializer whatever else it holds. Counting an escape as one keeps the
 * bound on the low side - a surrogate pair written as two `\uXXXX` escapes
 * counts two, which is what it decodes to - so a slot the bound clears is still
 * parsed and digested.
 *
 * Nothing here is parsed, unescaped or re-serialized; the scan stops the moment
 * the count passes the budget, so a multi-megabyte argument costs one linear
 * pass and no allocation of its content.
 */
export function quotedTextOverBudget(slot: string): boolean {
  let count = 0;
  let inString = false;
  for (let index = 0; index < slot.length; index += 1) {
    const character = slot[index];
    if (!inString) {
      if (character === '"') inString = true;
      continue;
    } else if (character === '"') {
      inString = false;
      continue;
    } else if (character === "\\") {
      // Step past the escape's own characters, then count it as the one code
      // unit it decodes to, through the same check as a literal character.
      index += slot[index + 1] === "u" ? 5 : 1;
    }
    count += 1;
    if (count > MAX_CANONICAL_JSON_CHARACTERS) return true;
  }
  return false;
}

/**
 * The key a session grant matches: the command id and the selected arguments
 * (every own argument, or only the declared `grantArguments`), with the
 * selection's top-level keys sorted so the order the arguments arrived in does
 * not matter. Nested objects keep their own insertion order, and the comparison
 * is JSON representation, not JavaScript equality: an argument whose value
 * serializes to nothing is dropped from the selection, so `{child: undefined}`
 * and `{}` produce the same key. A different rendered value is a different key,
 * which is why `npm test` does not cover `npm test; rm x`.
 *
 * Bytes are unchanged from the flow that computed this inline in `invoke.ts`,
 * and so is the order of the reads that build them. It is the planner's own
 * render without the opt-in scope and without the evidence; the exporter
 * renders the same tuple through the same function the plan does, so both use
 * one rendering algorithm.
 */
export function sessionGrantKey(
  call: CommandCall,
  scope?: string,
  grantArguments?: readonly string[],
): string {
  return renderGrant(call, grantArguments, false, scope).key;
}

/**
 * A contained command's session grants are scoped to the attested executor
 * policy they were made under, so a grant does not carry over to another
 * policy. A sandboxed call's grant (one made under the strict posture, BIT-662)
 * is scoped to the sandbox backend. A native command's key is unchanged.
 *
 * `null` is the unattested containment verdict's scope: an ordinary grant has
 * no scope to be made under there, so it is neither looked up nor offered. An
 * operator's opt-in for a gate mode does not consult this, which is why the
 * exclusion is the ordinary path's rather than the call's.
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
   * approved grant to the store this plan looked in: the one read of that store,
   * handed back rather than repeated after the approval await. It is an
   * enumerable property of a live plan object, so serializing the plan carries
   * it; it is not part of `GrantScope`, and no record shape has a field for it.
   * Present only when the call was eligible to be granted, which is the only
   * path that read the registry at all.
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
 * of its gate modes). A held key makes it an `allow` on the grant's own basis;
 * otherwise it stays an `ask` and carries the key and the offer an approval
 * would store.
 *
 * Eligibility decides whether the registry and the key are read at all; the
 * containment scope decides what an ordinary grant is scoped to. A gate mode's
 * opt-in skips both the scope and the `grantArguments` declaration: its grant is
 * scoped to `"operator-opt-in"` and its key selects the mode. An ordinary grant
 * under an unattested containment has no scope, so it is neither looked up nor
 * offered.
 *
 * `command.grantArguments` narrows both the key and the offer to the declared
 * arguments; an undeclared list means the whole selected set must match.
 *
 * The argument values are read at the key, and only where a key is built; the
 * `mode` the opt-in check reads is read for every call that is not denied. One
 * render of the grant tuple serves both the key and the offer. The reads happen
 * in main's order: the call's arguments for the opt-in check, the scoping
 * declaration, the selection, then the call's id.
 */
export function planToolCallDecision(
  command: CommandDefinition,
  call: CommandCall,
  policy: CommandPolicyResult,
  containment: ContainmentVerdict | undefined,
  policyContext: CommandPolicyContext,
): ToolCallPlan {
  // A `deny` stands on the policy's own verdict, so the plan returns here and
  // this function reads nothing else for it: not the `mode` the opt-in check
  // would read, not the registry, not the containment scope, not the scoping
  // declaration, and no argument value. The inline flow returned the policy's
  // refusal before it computed any of it.
  if (policy.decision === "deny") {
    return {
      outcome: "deny",
      authority: authorityForBasis(policy.authzBasis),
      basis: policy.authzBasis,
      reason: policy.reason,
      optedIn: false,
    };
  }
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
  // build: an eligible call under a scope that admits one. The `mode` above is
  // the one argument read every non-denied call makes.
  //
  // One render serves the key and every statement derived from it: the tuple is
  // rendered once as the array the runtime has always compared, and the offer's
  // values and digest are read out of element 1 of that render.
  //
  // The key names the call's id, not the registry's copy of it: an approval is
  // stored under the id the caller sent, and the runtime's own `sessionGrantKey`
  // has always been built from it. A registry that answers a lookup with a
  // command carrying another id (an alias, a projection) must not let a grant
  // recorded for one id cover the other.
  const rendered = grants === undefined || scope === null
    ? undefined
    : renderGrant(
      call,
      optedIn ? undefined : command.grantArguments,
      optedIn,
      scope,
    );

  if (policy.decision === "allow") {
    return {
      outcome: "allow",
      authority: authorityForBasis(policy.authzBasis),
      basis: policy.authzBasis,
      optedIn,
    };
  }
  if (rendered !== undefined && grants?.has(rendered.key) === true) {
    // A grant the operator made covers this call: its whole selected argument
    // set for an ordinary key, or only the declared names when the command
    // scopes its grants.
    const basis = optedIn
      ? "policy:allow:operator-opt-in-session-grant"
      : "policy:allow:session-grant";
    return {
      outcome: "allow",
      authority: authorityForBasis(basis),
      basis,
      grantKey: rendered.key,
      optedIn,
      grantRegistry: grants,
    };
  }
  // `null` is the unattested verdict's scope, and it produces no render, so an
  // offer here is made under a real scope.
  const offered = rendered === undefined || scope === null
    ? undefined
    : grantOfferOf(rendered, scope, optedIn);
  return {
    outcome: "ask",
    authority: authorityForBasis(policy.authzBasis),
    basis: policy.authzBasis,
    reason: policy.reason,
    ...(rendered === undefined ? {} : { grantKey: rendered.key }),
    optedIn,
    ...(offered === undefined ? {} : { grantOffer: offered }),
    // The registry travels with a key, because only a key can be stored. A call
    // that has no key to add has nothing to write it to.
    ...(rendered === undefined || grants === undefined
      ? {}
      : { grantRegistry: grants }),
  };
}

/**
 * The contract form of an offered session grant: which arguments it covers
 * (`exact_call` digests them, `arguments` names them, `mode` is a gate mode's
 * opt-in), the values that scope it, and the containment it is made under.
 *
 * Built from the one render beside the key, because the key is a comparison
 * token and this is evidence. Nothing here reads the call's arguments or the
 * command's declaration again: the values come from element 1 of that render,
 * and the names are the snapshot `renderGrant` took for the selection and
 * handed back for this.
 *
 * The two are still not identical statements. `values` keeps only those values
 * that are strings matching `SCOPE_VALUE_PATTERN`, where the key compares the
 * whole selected set as JSON, and an `exact_call` digest is `""` whenever
 * canonicalization produced no usable result - a slot past the serializer's
 * character budget, or a value it refuses to walk at all. Read the offer as the
 * best available description of the grant, not as proof of the call it covers;
 * nothing here throws for arguments it cannot digest or for a slot that is not
 * an object, so an undescribable call still reaches the operator.
 */
function grantOfferOf(
  rendered: RenderedGrant,
  scope: string | undefined,
  optedIn: boolean,
): GrantScope {
  const kind = optedIn
    ? "mode" as const
    : rendered.names === undefined
    ? "exact_call" as const
    : "arguments" as const;
  // An `exact_call` digest of a slot the canonical serializer will refuse is
  // `""` whatever the slot says, so a slot whose quoted strings alone are
  // already past the budget is not parsed: parsing it first would materialize
  // the whole argument tree only to have the digest decline the value it built,
  // which for a multi-megabyte argument is the allocation this shortcut avoids.
  // The bound counts decoded code units inside those strings rather than the
  // slot's text, because the serializer works on content: a raw JSON number with
  // thousands of trailing zeros, or a string written with an escape per
  // character, is a long slot that canonically renders short. The bound is
  // conservative - a slot it clears is still parsed and digested, so a digest is
  // never withheld by a guess. `arguments` and `mode` offers keep their values
  // whatever the slot's size.
  const overBudgetSlot = kind === "exact_call" &&
    quotedTextOverBudget(rendered.argsSlot);
  // Element 1 is parsed once, and both uses read that value: the scoping values
  // from it, and an `exact_call` digest of it. Parsing the slot again for the
  // digest would read nothing new - the text is fixed - so it would only pay to
  // walk the same value twice. `argumentsDigest` treats the parsed value exactly
  // as it treated the parse it was given before, including its `""` answer for
  // a value past the canonical serializer's budget.
  const slot = overBudgetSlot
    ? rendered.argsSlot
    : parseSlot(rendered.argsSlot);
  const record = typeof slot === "object" && slot !== null
    ? slot as Record<string, unknown>
    : undefined;
  return {
    kind,
    commandId: rendered.commandId,
    values: record === undefined
      ? {}
      : scopeValues(record, rendered.names),
    ...(kind === "exact_call"
      ? { argsDigest: overBudgetSlot ? "" : argumentsDigest(slot) }
      : {}),
    ...(scope === undefined ? {} : { containment: scope }),
    expires: "session_end",
  };
}
