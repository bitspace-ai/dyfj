/**
 * The deterministic mappings from what the runtime knows today onto the
 * permission decision contract (`contract/policy-decision.ts`): a command's
 * declared effects, an external agent's declared tool kind, and an existing
 * `authz_basis` string.
 *
 * Pure functions over their arguments. They record nothing, decide nothing and
 * read no configuration; the code that builds a request and a result from them
 * comes later. What they return is audit evidence: an effect list, a basis
 * string and a set of scoping values. These functions check none of the
 * requirements that evidence is later held to, and two belong to code still to
 * be written: the four-argument cap on a declared scoping list (declaration
 * validation) and which commands may offer a grant (the grant consumers).
 *
 * Two of them take a call's arguments, with different reach.
 * `argumentsDigest` reads the whole argument value, to hash it: nothing is
 * copied out, and a value `canonicalJson` refuses yields `""` rather than a
 * digest of something else. `scopeValues` reads only the names it is given, and
 * keeps only the values that match `SCOPE_VALUE_PATTERN`. Neither decides
 * anything: an effect list, a basis string and a set of scoping values say what
 * a call would be decided on, and the caller that builds an `OperationRequest`
 * is what turns them into a record.
 */

import { createHash } from "node:crypto";
import {
  type DecisionAuthority,
  type OperationEffect,
  OPERATION_EFFECTS,
  SCOPE_VALUE_PATTERN,
} from "../contract/policy-decision.ts";
import { canonicalJson } from "../kernel/canonical-json.ts";
import type { CommandCall, CommandDefinition, CommandEffect } from "./definition.ts";

/** Fixed order for sorting and de-duplicating a mapped effect list. */
const EFFECT_ORDER: ReadonlyMap<OperationEffect, number> = new Map(
  OPERATION_EFFECTS.map((effect, index) => [effect, index]),
);

/** Map one declared `CommandEffect` onto the normalized effect classes. */
function operationEffect(
  effect: CommandEffect,
  command: CommandDefinition,
  call: CommandCall,
): OperationEffect[] {
  switch (effect) {
    // Both are a read the command performs on this machine.
    case "read.memory":
    case "read.filesystem":
      return ["read.local"];
    case "read.external":
      return ["read.external"];
    case "write.filesystem":
      return ["write.local"];
    case "write.external":
      return ["write.external"];
    // The paid/local distinction is a billing class, not an operation class.
    case "call.model.local":
    case "call.model.paid":
      return ["call.model"];
    case "run.checks":
    case "run.process":
      return [
        command.containment?.escapesSandbox?.(call) === true
          ? "run.unsandboxed"
          : "run.process",
      ];
    // Dropped: every command emits events, so the effect says nothing about
    // what the call can reach.
    case "emit.event":
      return [];
  }
}

/**
 * The normalized effects, sorted by `OPERATION_EFFECTS` order with duplicates
 * removed. An envelope that maps to nothing is `["unknown"]`: a decision record
 * always says what was asked.
 */
export function operationEffects(
  command: CommandDefinition,
  call: CommandCall,
): OperationEffect[] {
  const mapped = new Set<OperationEffect>();
  for (const effect of command.permission.effects) {
    for (const normalized of operationEffect(effect, command, call)) {
      mapped.add(normalized);
    }
  }
  if (mapped.size === 0) return ["unknown"];
  return [...mapped].sort(
    (left, right) => (EFFECT_ORDER.get(left) ?? 0) - (EFFECT_ORDER.get(right) ?? 0),
  );
}

/**
 * The normalized effect of an ACP permission request, from the agent's own
 * declared tool kind (`terminalAcpToolKind`). A hint, never a fact: the agent
 * labelled the request.
 */
export function agentPermissionEffects(kind: string): OperationEffect[] {
  switch (kind) {
    case "read":
    case "search":
      return ["read.local"];
    case "edit":
    case "delete":
    case "move":
      return ["write.local"];
    case "fetch":
      return ["read.external"];
    // Inferred: an agent raises a permission request for `execute` when the
    // command needs to leave its own sandbox.
    case "execute":
      return ["run.unsandboxed"];
    case "think":
    case "switch_mode":
    case "other":
      return ["unknown"];
    default:
      return ["unknown"];
  }
}

/**
 * Every basis that decides a permission decision first, and what decided it.
 *
 * A basis that is not here is not classified. That is deliberate: a basis this
 * table does not know is either one somebody added without deciding what
 * authority it carries, or a resolution rather than a first decision. Filing
 * either as `"rule"` would credit an operator's answer, or an unmapped new
 * basis, to the rulebook, and a record could not tell that apart from a rule
 * decision. An operator's own answer bases (`policy:deny:approval-denied` and
 * the `policy:allow:operator-approved*` family) are resolutions and have no
 * entry here at all.
 */
const BASIS_AUTHORITY: ReadonlyMap<string, DecisionAuthority> = new Map<
  string,
  DecisionAuthority
>([
  // An existing session grant decided, not a rule.
  ["policy:allow:session-grant", "grant"],
  ["policy:allow:operator-opt-in-session-grant", "grant"],
  // The fall-through default decided.
  ["policy:ask:default", "default"],
  ["policy:deny:default", "default"],
  // A rule in the command's declared envelope, or the read-only allowlist.
  ["policy:allow:read-only-local", "rule"],
  ["policy:allow:operator-profile", "rule"],
  ["policy:allow:operator-configured-external-read", "rule"],
  ["policy:allow:operator-configured-recall", "rule"],
  ["policy:allow:bash-allowlist", "rule"],
  ["policy:allow:attested-envelope", "rule"],
  ["policy:allow:sandboxed", "rule"],
  ["policy:ask:envelope-limit", "rule"],
  ["policy:ask:unsandboxed", "rule"],
  // A rule refused or stopped the call before it asked anyone.
  ["policy:deny:invalid-arguments", "rule"],
  ["policy:deny:unknown-command", "rule"],
  ["policy:deny:envelope-limit", "rule"],
  ["policy:deny:precheck", "rule"],
  ["policy:deny:unsandboxed-without-reason", "rule"],
  ["policy:deny:unsandboxed-headless", "rule"],
]);

/**
 * What decided a permission decision, from the `authz_basis` string the
 * decision carried first, or `undefined` when that basis is not one this
 * mapping classifies.
 *
 * Only a basis a decision started from is classified. An operator's answer is
 * the record's resolution, not its authority: `policy:deny:approval-denied` and
 * the `policy:allow:operator-approved*` bases say what a person chose, and
 * passing one here asks the wrong question, so they return `undefined` rather
 * than `"rule"`. `"rule"` is reserved for the bases listed as rules above, so a
 * basis that appears in the runtime without an entry here fails to classify
 * rather than silently reading as a rulebook decision.
 */
export function authorityForBasis(
  basis: string,
): DecisionAuthority | undefined {
  return BASIS_AUTHORITY.get(basis);
}

/**
 * sha256 hex of `canonicalJson(value)`, so two structurally equal argument
 * objects digest alike. `""` when `canonicalJson` refuses the value (over its
 * budget): the record then says the arguments were not comparable rather than
 * carrying a digest of something else. Raw arguments never leave this function.
 */
export function argumentsDigest(value: unknown): string {
  const canonical = canonicalJson(value);
  if (canonical === undefined) return "";
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * The declared scoping values present in `arguments` that match
 * `SCOPE_VALUE_PATTERN`.
 *
 * Matching the pattern is a shape check, not a meaning check: the pattern admits
 * `.`, `_`, `:`, `/` and `-` after the first character, so a value that names a
 * path or a URL matches it like an identifier does. What the value means is a
 * question for the code that compares it against a grant.
 *
 * Only an own property of `arguments` counts, so a value inherited from its
 * prototype is not a value the call supplied. A value that is absent, is not a
 * string, or does not match `SCOPE_VALUE_PATTERN` is left out, so the call is
 * simply not covered by a grant scoped to it. Nothing else from `arguments` is
 * copied.
 *
 * Each kept value becomes an own data property of the returned record, even
 * when the declared name is `__proto__`: assigning that name would set the
 * record's prototype and drop the value instead of adding an entry.
 *
 * What comes back is partial audit evidence, not a picture of the call: the
 * names the command declared and nothing else, so a call carrying other
 * arguments projects the same record as one carrying none, and a declared value
 * that failed the pattern is indistinguishable from one that was absent. Read a
 * record's `scope` as "these declared values were supplied", never as "these
 * were the arguments".
 */
export function scopeValues(
  arguments_: Record<string, unknown>,
  names: readonly string[] | undefined,
): Record<string, string> {
  if (names === undefined) return {};
  const kept: Array<[string, string]> = [];
  for (const name of names) {
    if (!Object.hasOwn(arguments_, name)) continue;
    const value = arguments_[name];
    if (typeof value === "string" && SCOPE_VALUE_PATTERN.test(value)) {
      kept.push([name, value]);
    }
  }
  return Object.fromEntries(kept);
}

/** The ACP tool kinds an agent may declare, as the protocol names them. */
export const ACP_TOOL_KINDS: ReadonlySet<string> = new Set([
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
]);

/**
 * The declared ACP tool kind, or `"(not supplied)"` for an absent, empty or
 * unrecognised one. A kind outside the protocol's vocabulary is treated as no
 * label at all rather than passed through.
 *
 * Moved here from `server/rpc/approval.ts`, which still imports and re-exports
 * it, so its one caller is unchanged: that module's `approverOver`, which
 * passes `prompt.toolCall.kind` through it to label the "ACP kind" line of an
 * external-agent permission prompt. The contract's own use, as the source of
 * `OperationTarget.acpKind`, is the caller still to come.
 */
export function terminalAcpToolKind(value: string | undefined): string {
  return value !== undefined && ACP_TOOL_KINDS.has(value)
    ? value
    : "(not supplied)";
}
