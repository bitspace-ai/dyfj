// Every native tool call writes one `policy_decision` record before its
// `tool_call` event: what was asked, what decided it, and what the operator
// answered (`contract/policy-decision.ts`, "Resolution and final basis").
// These tests collect what `invokeCommandWithEvent` writes and read the pair.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DecisionRecord } from "../contract/policy-decision.ts";
import type { EventInsert } from "../store/mod.ts";
import type {
  CommandCall,
  CommandDefinition,
  ToolApprovalVerdict,
} from "./definition.ts";
import { invokeCommandWithEvent } from "./invoke.ts";
import { createCommandRegistry } from "./registry.ts";

const SESSION = "01TESTSESSION00000000000000";
const TRACE = "0123456789abcdef0123456789abcdef";

/** A command that asks, optionally scoping its grant on `issueId`. */
function writeCommand(
  overrides: Partial<CommandDefinition<string>> = {},
): CommandDefinition<string> {
  return {
    id: "mcp.linear.save_comment",
    title: "Save Comment",
    description: "Add a comment to an issue.",
    inputSchema: {
      type: "object",
      required: ["issueId", "body"],
      properties: {
        issueId: { type: "string" },
        body: { type: "string" },
      },
      additionalProperties: false,
    },
    permission: {
      effects: ["write.external", "emit.event"],
      defaultDecision: "ask",
      resources: ["issue:comment"],
      network: "external",
      filesystem: "none",
      cost: "none",
    },
    executor: () => "commented",
    ...overrides,
  };
}

function call(
  arguments_: Record<string, unknown> = {
    issueId: "BIT-928",
    body: "sentinel-argument-value",
  },
  overrides: Partial<CommandCall> = {},
): CommandCall {
  return {
    commandId: "mcp.linear.save_comment",
    callId: "call-1",
    caller: { principalId: "workbench", principalType: "agent" },
    arguments: arguments_,
    ...overrides,
  };
}

/** Invoke and collect every event the call writes, in order. */
async function invoke(
  command: CommandDefinition<string>,
  callOrArguments: CommandCall | Record<string, unknown> = call(),
  approve?: (request: unknown) => Promise<ToolApprovalVerdict>,
  context: {
    decisionRoute?: { route: "native" | "acp"; runnerProfile?: string };
    sessionGrants?: Set<string>;
    loopback?: boolean;
    permissionLevel?: "strict" | "operator";
  } = {},
) {
  const events: EventInsert[] = [];
  const arguments_ = typeof callOrArguments === "function" ? {} : callOrArguments;
  const result = await invokeCommandWithEvent(
    createCommandRegistry([command]),
    "callId" in arguments_ ? arguments_ as CommandCall : call(arguments_),
    {
      sessionId: SESSION,
      traceId: TRACE,
      ...(context.decisionRoute === undefined
        ? {}
        : { decisionRoute: context.decisionRoute }),
      writeEvent: (event) => {
        events.push(event);
      },
    },
    approve === undefined ? undefined : async (request) => approve(request),
    {
      permissionLevel: context.permissionLevel,
      loopback: context.loopback ?? true,
      ...(context.sessionGrants === undefined
        ? {}
        : { sessionGrants: context.sessionGrants as never }),
    },
  );
  return { result, events };
}

/** The pair every call writes: the decision record, then the tool call. */
function pair(events: EventInsert[]): {
  decision: DecisionRecord;
  event: EventInsert;
} {
  assert.deepStrictEqual(
    events.map((each) => each.event_type),
    ["policy_decision", "tool_call"],
    "one policy_decision before the tool_call",
  );
  return {
    decision: JSON.parse(String(events[0]!.content)) as DecisionRecord,
    event: events[1]!,
  };
}

describe("tool-call decision records", () => {
  it("an allowed call writes policy_decision, then tool_call, agreeing on the basis", async () => {
    const { result, events } = await invoke(
      writeCommand({
        permission: {
          effects: ["read.filesystem", "emit.event"],
          defaultDecision: "allow",
          resources: ["issue:read"],
          network: "local",
          filesystem: "read",
          cost: "none",
        },
      }),
      { issueId: "BIT-928", body: "sentinel-argument-value" },
    );
    const { decision, event } = pair(events);
    assert.strictEqual(result.decision, "allow");
    assert.strictEqual(decision.request.point, "tool_call");
    assert.strictEqual(decision.request.callId, "call-1");
    assert.deepStrictEqual(decision.request.actor, {
      principalId: "workbench",
      principalType: "agent",
      sessionId: SESSION,
      route: "native",
      loopback: true,
      posture: "strict",
    });
    assert.deepStrictEqual(decision.request.effects, ["read.local"]);
    assert.strictEqual(decision.request.effectsSource, "command_declared");
    assert.strictEqual(
      decision.request.target.resource,
      "command:mcp.linear.save_comment",
    );
    assert.deepStrictEqual(decision.request.scope, {});
    assert.strictEqual(decision.result.authority, "rule");
    assert.deepStrictEqual(decision.resolution, { kind: "none" });
    assert.strictEqual(decision.finalOutcome, "allow");
    assert.strictEqual(decision.finalBasis, event.authz_basis);
    // The record's own event agrees with the tool_call row it precedes.
    assert.strictEqual(events[0]!.authz_basis, event.authz_basis);
    assert.strictEqual(events[0]!.permission_verdict, null);
    assert.strictEqual(events[0]!.tool_name, "mcp.linear.save_comment");
    assert.strictEqual(events[0]!.tool_call_id, "call-1");
    assert.strictEqual(events[0]!.principal_id, "dyfj-workbench");
    assert.strictEqual(events[0]!.principal_type, "service");
    assert.strictEqual(events[0]!.action, "enforce");
  });

  it("a policy denial records the plan's result and no ask", async () => {
    const { events } = await invoke(
      writeCommand({
        permission: {
          effects: ["write.external", "emit.event"],
          defaultDecision: "deny",
          resources: ["issue:comment"],
          network: "external",
          filesystem: "none",
          cost: "none",
        },
      }),
    );
    const { decision, event } = pair(events);
    assert.strictEqual(decision.result.outcome, "deny");
    assert.strictEqual(decision.result.basis, "policy:deny:default");
    assert.strictEqual(decision.finalOutcome, "deny");
    assert.strictEqual(decision.finalBasis, "policy:deny:default");
    assert.strictEqual(decision.finalBasis, event.authz_basis);
    assert.deepStrictEqual(decision.resolution, { kind: "none" });
    assert.strictEqual(events[0]!.permission_verdict, null);
  });

  it("an unknown command records unknown effects and the unknown-command basis", async () => {
    const events: EventInsert[] = [];
    await invokeCommandWithEvent(
      createCommandRegistry([]),
      call({}, { commandId: "no.such.command" }),
      {
        sessionId: SESSION,
        traceId: TRACE,
        writeEvent: (event) => {
          events.push(event);
        },
      },
    );
    const { decision, event } = pair(events);
    assert.deepStrictEqual(decision.request.effects, ["unknown"]);
    assert.strictEqual(decision.result.outcome, "deny");
    assert.strictEqual(decision.result.basis, "policy:deny:unknown-command");
    assert.strictEqual(decision.finalOutcome, "deny");
    assert.strictEqual(decision.finalBasis, "policy:deny:unknown-command");
    assert.strictEqual(decision.finalBasis, event.authz_basis);
  });

  it("a precheck refusal records finalBasis policy:deny:precheck", async () => {
    const { events } = await invoke(
      writeCommand({
        precheck: () => Promise.resolve("this run cannot start: no branch"),
      }),
    );
    const { decision, event } = pair(events);
    assert.strictEqual(decision.finalBasis, "policy:deny:precheck");
    assert.strictEqual(decision.finalOutcome, "deny");
    assert.strictEqual(decision.result.outcome, "deny");
    assert.strictEqual(decision.finalBasis, event.authz_basis);
    assert.deepStrictEqual(decision.resolution, { kind: "none" });
  });

  it("an approval the operator gives once records answered/approved/operator", async () => {
    const { events } = await invoke(
      writeCommand(),
      call(),
      () => Promise.resolve({ decision: "approve" }),
    );
    const { decision, event } = pair(events);
    assert.strictEqual(decision.result.outcome, "ask");
    assert.deepStrictEqual(decision.resolution, {
      kind: "answered",
      verdict: "approved",
      answeredBy: "operator",
    });
    assert.strictEqual(decision.finalOutcome, "allow");
    assert.strictEqual(
      decision.finalBasis,
      "policy:allow:operator-approved",
    );
    assert.strictEqual(decision.finalBasis, event.authz_basis);
    assert.strictEqual(events[0]!.permission_verdict, "approved");
    assert.strictEqual(events[0]!.principal_id, "workbench");
    assert.strictEqual(events[0]!.principal_type, "human");
    assert.strictEqual(events[0]!.action, "decide");
  });

  it("an operator denial records answered/denied/operator and the denied basis", async () => {
    const { events } = await invoke(
      writeCommand(),
      call(),
      () => Promise.resolve({ decision: "deny", reason: "no", source: "operator" }),
    );
    const { decision, event } = pair(events);
    assert.deepStrictEqual(decision.resolution, {
      kind: "answered",
      verdict: "denied",
      answeredBy: "operator",
    });
    assert.strictEqual(decision.finalOutcome, "deny");
    assert.strictEqual(decision.finalBasis, "policy:deny:approval-denied");
    assert.strictEqual(decision.finalBasis, event.authz_basis);
    assert.strictEqual(events[0]!.permission_verdict, "denied");
    assert.strictEqual(events[0]!.principal_type, "human");
    assert.strictEqual(events[0]!.action, "decide");
  });

  it("a denial by the fail-closed default approver records answered/denied/policy", async () => {
    // No approver is injected: the transport's fail-closed default denies.
    const events: EventInsert[] = [];
    await invokeCommandWithEvent(
      createCommandRegistry([writeCommand()]),
      call(),
      {
        sessionId: SESSION,
        traceId: TRACE,
        writeEvent: (event) => {
          events.push(event);
        },
      },
    );
    const { decision } = pair(events);
    assert.deepStrictEqual(decision.resolution, {
      kind: "answered",
      verdict: "denied",
      answeredBy: "policy",
    });
    assert.strictEqual(decision.finalBasis, "policy:deny:approval-denied");
  });

  it("a session grant is offered, made, and matches the next identical call", async () => {
    const sessionGrants = new Set<string>();
    const policy = {
      permissionLevel: "strict" as const,
      loopback: true,
      sessionGrants: sessionGrants as never,
    };
    const approve = (request: { grantable?: boolean }) => {
      // Without a containment verdict the call is not grantable, so no key is
      // offered; this command is, by declaration.
      assert.strictEqual(request.grantable, true);
      return Promise.resolve({ decision: "approve" as const, scope: "session" as const });
    };
    const command = writeCommand({ grantable: true });
    const first = await invokeCommandWithEvent(
      createCommandRegistry([command]),
      call({ issueId: "BIT-928", body: "first comment" }),
      {
        sessionId: SESSION,
        traceId: TRACE,
        writeEvent: () => {},
      },
      approve,
      policy,
    );
    assert.strictEqual(
      first.authzBasis,
      "policy:allow:operator-approved-session-grant",
    );
    const firstEvents: EventInsert[] = [];
    const second = await invokeCommandWithEvent(
      createCommandRegistry([command]),
      call({ issueId: "BIT-928", body: "first comment" }),
      {
        sessionId: SESSION,
        traceId: TRACE,
        writeEvent: (event) => {
          firstEvents.push(event);
        },
      },
      () => {
        throw new Error("the grant must answer this one");
      },
      policy,
    );
    assert.strictEqual(
      second.authzBasis,
      "policy:allow:session-grant",
    );
    const { decision, event } = pair(firstEvents);
    assert.strictEqual(decision.result.outcome, "allow");
    assert.strictEqual(decision.result.authority, "grant");
    assert.strictEqual(decision.result.basis, "policy:allow:session-grant");
    assert.deepStrictEqual(decision.resolution, { kind: "none" });
    assert.strictEqual(decision.finalBasis, "policy:allow:session-grant");
    assert.strictEqual(decision.finalBasis, event.authz_basis);
    assert.strictEqual(firstEvents[0]!.permission_verdict, null);
    assert.strictEqual(firstEvents[0]!.principal_type, "service");
  });

  it("the first ask records the grant on offer, and the approval records it made", async () => {
    const events: EventInsert[] = [];
    await invokeCommandWithEvent(
      createCommandRegistry([
        writeCommand({ grantable: true, grantArguments: ["issueId"] }),
      ]),
      call({ issueId: "BIT-928", body: "sentinel-argument-value" }),
      {
        sessionId: SESSION,
        traceId: TRACE,
        writeEvent: (event) => {
          events.push(event);
        },
      },
      () =>
        Promise.resolve({ decision: "approve" as const, scope: "session" as const }),
      // A grant is offered only on a loopback turn with a session registry.
      { loopback: true, sessionGrants: new Set<string>() },
    );
    const { decision } = pair(events);
    assert.strictEqual(decision.result.outcome, "ask");
    assert.strictEqual(decision.result.grantOffer?.kind, "arguments");
    assert.deepStrictEqual(decision.result.grantOffer?.values, {
      issueId: "BIT-928",
    });
    assert.strictEqual(decision.resolution.kind, "answered");
    if (decision.resolution.kind !== "answered") return;
    // A session approval stores the key the plan offered, so the record says
    // the grant was made, in the contract form of the offer.
    assert.strictEqual(decision.resolution.grantCreated?.kind, "arguments");
    assert.deepStrictEqual(decision.resolution.grantCreated?.values, {
      issueId: "BIT-928",
    });
    assert.strictEqual(
      decision.finalBasis,
      "policy:allow:operator-approved-session-grant",
    );
  });

  it("a bridged call records the acp route and the turn's profile", async () => {
    const { events } = await invoke(
      writeCommand(),
      call(),
      () => Promise.resolve({ decision: "approve" }),
      {
        decisionRoute: { route: "acp", runnerProfile: "codex-chatgpt" },
      },
    );
    const { decision } = pair(events);
    assert.strictEqual(decision.request.actor.route, "acp");
    assert.strictEqual(
      decision.request.actor.runnerProfile,
      "codex-chatgpt",
    );
    // The runner columns stay ACP-permission-only: a bridged tool call is a
    // tool call, so its record carries no runner columns.
    assert.strictEqual(events[0]!.runner_profile, undefined);
  });

  it("the record carries no raw argument value that is not a declared scoping value", async () => {
    const { events } = await invoke(
      writeCommand(),
      call({ issueId: "BIT-928", body: "sentinel-argument-value" }),
      () => Promise.resolve({ decision: "approve" }),
    );
    const { decision } = pair(events);
    const content = JSON.stringify(decision);
    assert.ok(
      !content.includes("sentinel-argument-value"),
      `the record carries a raw argument value: ${content}`,
    );
    // The arguments are represented by their digest, never by their content.
    assert.match(decision.request.argsDigest, /^[0-9a-f]{64}$/);
  });

  it("a declared scoping value appears in the record's scope", async () => {
    const { events } = await invoke(
      writeCommand({ grantable: true, grantArguments: ["issueId"] }),
      call({ issueId: "BIT-928", body: "sentinel-argument-value" }),
    );
    const { decision } = pair(events);
    assert.deepStrictEqual(decision.request.scope, { issueId: "BIT-928" });
    const content = JSON.stringify(decision);
    assert.ok(content.includes("BIT-928"));
    assert.ok(
      !content.includes("sentinel-argument-value"),
      `an undeclared argument value reached the record: ${content}`,
    );
  });
});