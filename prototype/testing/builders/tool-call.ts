// Builders for the tool-call decision planner's tests (`src/tools/`): the
// command definitions, calls, session registries and policy results a planner
// case is written from, each carrying only the fields the planner reads.
// Runtime code never imports this module.

import type {
  CommandCall,
  CommandDefinition,
  CommandPolicyResult,
  ContainmentVerdict,
  SessionGrants,
} from "../../src/tools/definition.ts";
import type { CommandPolicyContext } from "../../src/tools/policy.ts";

/** A command carrying only what the planner reads. */
export function command(
  overrides: Partial<CommandDefinition> = {},
): CommandDefinition {
  return {
    id: "bash",
    title: "Run",
    description: "run",
    inputSchema: { type: "object" },
    permission: {
      effects: ["run.process"],
      defaultDecision: "allow",
      resources: [],
    },
    grantable: true,
    executor: () => undefined,
    ...overrides,
  };
}

export function call(
  arguments_: Record<string, unknown> = {},
  commandId = "bash",
): CommandCall {
  return {
    commandId,
    callId: "call-1",
    caller: { principalId: "dyfj-agent", principalType: "agent" },
    arguments: arguments_,
  };
}

/** A registry holding `keys`, recording what a planner asked it. */
export function grants(
  keys: string[] = [],
): SessionGrants & { keys: Set<string> } {
  const held = new Set(keys);
  return {
    keys: held,
    has: (key) => held.has(key),
    add: (key) => void held.add(key),
  };
}

/**
 * A policy context carrying a session-grants registry, which is what makes a
 * grant offerable at all: a session with no registry is never offered one.
 */
export function session(
  overrides: Omit<CommandPolicyContext, "sessionGrants"> & {
    held?: SessionGrants;
  } = {},
): CommandPolicyContext & { held: SessionGrants } {
  const { held = grants(), ...rest } = overrides;
  return { ...rest, sessionGrants: held, held };
}

export const allow = (authzBasis: string): CommandPolicyResult => ({
  decision: "allow",
  authzBasis,
});

export const ask = (
  authzBasis: string,
  reason?: string,
): CommandPolicyResult => ({
  decision: "ask",
  authzBasis,
  ...(reason === undefined ? {} : { reason }),
});

export const deny = (
  authzBasis: string,
  reason: string,
): CommandPolicyResult => ({
  decision: "deny",
  authzBasis,
  reason,
});

export const UNATTESTED: ContainmentVerdict = {
  status: "unattested",
  reason: "no envelope",
};

export const SANDBOXED: ContainmentVerdict = {
  status: "sandboxed",
  backend: "srt",
};
