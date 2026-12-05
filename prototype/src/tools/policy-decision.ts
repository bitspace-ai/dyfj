/**
 * The deterministic mappings from what the runtime knows today onto the
 * permission decision contract (`contract/policy-decision.ts`): a command's
 * declared effects, an external agent's declared tool kind, and an existing
 * `authz_basis` string.
 *
 * Pure functions over their arguments. They record nothing, decide nothing and
 * read no configuration; the code that builds a request and a result from them
 * comes later. What they return is audit evidence (an effect list, a basis
 * string and a set of scoping values), and none of it is an obligation: the
 * four-argument cap on a declared scoping list and which commands may offer a
 * grant belong to the declaration validation and the grant-consuming slice
 * still to be written, and neither is enforced here.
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

/** The bases that mean an existing session grant decided, not a rule. */
const GRANT_BASES: ReadonlySet<string> = new Set([
  "policy:allow:session-grant",
  "policy:allow:operator-opt-in-session-grant",
]);

/** The bases that mean the fall-through default decided. */
const DEFAULT_BASES: ReadonlySet<string> = new Set([
  "policy:ask:default",
  "policy:deny:default",
]);

/** What decided a verdict, from the `authz_basis` string it carries. */
export function authorityForBasis(basis: string): DecisionAuthority {
  if (GRANT_BASES.has(basis)) return "grant";
  if (DEFAULT_BASES.has(basis)) return "default";
  return "rule";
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
 * The declared scoping values present in `arguments` that are identifier-shaped.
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
