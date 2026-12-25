// Tests for the deterministic mappings onto the decision contract
// (`contract/policy-decision.ts`). One test per row of each mapping table the
// contract states, plus the ordering, digest and scoping rules. Every assertion
// here is a run-time check of what a function returns; what the contract's types
// require is pinned by the typecheck in `contract/policy-decision.test.ts`.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type DecisionAuthority,
  type DecisionRecord,
  type GrantScope,
  MAX_SCOPE_ARGUMENTS,
  type OperationRequest,
  OPERATION_EFFECTS,
  POLICY_DECISION_VERSION,
  SCOPE_VALUE_PATTERN,
} from "../contract/policy-decision.ts";
import { canonicalJson } from "../kernel/canonical-json.ts";
import type {
  CommandCall,
  CommandDefinition,
  CommandEffect,
  Containment,
} from "./definition.ts";
import {
  ACP_TOOL_KINDS,
  agentPermissionEffects,
  argumentsDigest,
  authorityForBasis,
  operationEffects,
  DecisionRecordTooLargeError,
  policyDecisionEventFields,
  type PolicyDecisionEventContext,
  scopeValues,
  terminalAcpToolKind,
} from "./policy-decision.ts";

/** A definition carrying only the declared effects and containment. */
function command(
  effects: CommandEffect[],
  containment?: Containment,
): CommandDefinition {
  return {
    id: "t",
    title: "T",
    description: "",
    inputSchema: { type: "object" },
    permission: { effects, defaultDecision: "ask", resources: [] },
    containment,
    executor: () => undefined,
  };
}

/** A call with only what the mappings read. */
function call(arguments_: Record<string, unknown> = {}): CommandCall {
  return {
    commandId: "t",
    callId: "call-1",
    caller: { principalId: "dyfj-agent", principalType: "agent" },
    arguments: arguments_,
  };
}

/** A containment whose only behaviour is the escape declaration under test. */
function escaping(escapes: boolean): Containment {
  return {
    route: "srt",
    attest: () => Promise.resolve({ status: "sandboxed", backend: "srt" }),
    escapesSandbox: () => escapes,
  };
}

describe("operationEffects: CommandEffect to OperationEffect", () => {
  const rows: Array<[CommandEffect, string]> = [
    ["read.memory", "read.local"],
    ["read.filesystem", "read.local"],
    ["read.external", "read.external"],
    ["write.filesystem", "write.local"],
    ["write.external", "write.external"],
    ["call.model.local", "call.model"],
    ["call.model.paid", "call.model"],
    ["run.checks", "run.process"],
    ["run.process", "run.process"],
  ];
  for (const [effect, expected] of rows) {
    it(`${effect} is ${expected}`, () => {
      assert.deepEqual(operationEffects(command([effect]), call()), [expected]);
    });
  }

  it("drops emit.event, leaving no effect", () => {
    assert.deepEqual(operationEffects(command(["emit.event"]), call()), [
      "unknown",
    ]);
  });

  it("reports run.unsandboxed when the containment escapes the sandbox", () => {
    assert.deepEqual(
      operationEffects(command(["run.process"], escaping(true)), call()),
      ["run.unsandboxed"],
    );
  });

  it("reports run.process when the containment does not escape", () => {
    assert.deepEqual(
      operationEffects(command(["run.process"], escaping(false)), call()),
      ["run.process"],
    );
  });

  it("moves run.checks on the containment's escape declaration too", () => {
    // `run.checks` maps like `run.process`, so a check that leaves the sandbox
    // is an unsandboxed run and one that does not is a contained process.
    assert.deepEqual(
      operationEffects(command(["run.checks"], escaping(true)), call()),
      ["run.unsandboxed"],
    );
    assert.deepEqual(
      operationEffects(command(["run.checks"], escaping(false)), call()),
      ["run.process"],
    );
  });

  it("collapses duplicates", () => {
    assert.deepEqual(
      operationEffects(command(["read.memory", "read.filesystem"]), call()),
      ["read.local"],
    );
  });

  it("sorts by OPERATION_EFFECTS order", () => {
    const effects: CommandEffect[] = [
      "write.external",
      "read.external",
      "read.filesystem",
    ];
    const mapped = operationEffects(command(effects), call());
    assert.deepEqual(mapped, ["read.local", "read.external", "write.external"]);
    assert.deepEqual(mapped, [...OPERATION_EFFECTS].filter((e) => mapped.includes(e)));
  });
});

describe("agentPermissionEffects: ACP tool kind to OperationEffect", () => {
  const rows: Array<[string, string]> = [
    ["read", "read.local"],
    ["search", "read.local"],
    ["edit", "write.local"],
    ["delete", "write.local"],
    ["move", "write.local"],
    ["fetch", "read.external"],
    ["execute", "run.unsandboxed"],
    ["think", "unknown"],
    ["switch_mode", "unknown"],
    ["other", "unknown"],
    ["(not supplied)", "unknown"],
  ];
  for (const [kind, expected] of rows) {
    it(`${kind} is ${expected}`, () => {
      assert.deepEqual(agentPermissionEffects(kind), [expected]);
    });
  }
});

describe("authorityForBasis: an initial decision basis to its authority", () => {
  // What decided the decision the contract records first: a rule, an existing
  // session grant, or the fall-through default.
  // Every entry of the mapping's table: twenty-three bases, counted below so a
  // row deleted here fails rather than quietly narrowing the coverage. A basis
  // added to the table needs a row here, and the counterpart check is the
  // contract's `authority` comment plus review of the table itself.
  const rows: Array<[string, DecisionAuthority]> = [
    ["policy:allow:session-grant", "grant"],
    ["policy:allow:operator-opt-in-session-grant", "grant"],
    ["policy:ask:default", "default"],
    ["policy:deny:default", "default"],
    ["policy:allow:read-only-local", "rule"],
    ["policy:allow:operator-profile", "rule"],
    ["policy:allow:operator-configured-external-read", "rule"],
    ["policy:allow:operator-configured-recall", "rule"],
    ["policy:allow:bash-allowlist", "rule"],
    ["policy:allow:attested-envelope", "rule"],
    ["policy:allow:sandboxed", "rule"],
    ["policy:ask:envelope-limit", "rule"],
    ["policy:ask:unsandboxed", "rule"],
    ["policy:ask:sandbox-capability", "rule"],
    ["policy:deny:invalid-arguments", "rule"],
    ["policy:deny:unknown-command", "rule"],
    ["policy:deny:envelope-limit", "rule"],
    ["policy:deny:precheck", "rule"],
    ["policy:deny:unsandboxed-without-reason", "rule"],
    ["policy:deny:unsandboxed-headless", "rule"],
    ["policy:deny:sandbox-conflict", "rule"],
    ["policy:deny:sandbox-capability-unavailable", "rule"],
    ["policy:deny:sandbox-capability-headless", "rule"],
  ];
  it("covers every basis the mapping classifies", () => {
    assert.equal(rows.length, 23);
  });
  for (const [basis, expected] of rows) {
    it(`${basis} is ${expected}`, () => {
      assert.equal(authorityForBasis(basis), expected);
    });
  }

  // An operator's answer is a resolution, not an authority, so these are not
  // classified at all: filing either as a rule credits a person's answer to a
  // rulebook, which no reader could tell apart from a real rule decision.
  const answers = [
    "policy:deny:approval-denied",
    "policy:allow:operator-approved",
    "policy:allow:operator-approved-session-grant",
    "policy:allow:operator-approved-opt-in-session-grant",
  ];
  for (const basis of answers) {
    it(`an operator's answer (${basis}) is not filed as a rule`, () => {
      assert.equal(authorityForBasis(basis), undefined);
    });
  }

  // A basis this mapping does not know is classified by whoever adds it, not
  // silently filed as a rule: a new grant basis would otherwise record every
  // decision it made as a rule decision.
  const unrecognised = [
    "policy:allow:mode-session-grant",
    "policy:allow:read-only-locl",
    "policy:ask:agent-permission",
    "",
  ];
  for (const basis of unrecognised) {
    it(`an unrecognised basis (${basis || "empty"}) is not filed as a rule`, () => {
      assert.equal(authorityForBasis(basis), undefined);
    });
  }
});

describe("argumentsDigest", () => {
  it("is insensitive to key order", () => {
    assert.equal(
      argumentsDigest({ b: 1, a: 2 }),
      argumentsDigest({ a: 2, b: 1 }),
    );
  });

  it("is empty when canonicalJson gives up on the value", () => {
    // Beyond the depth budget, so canonicalJson returns undefined.
    let deep: Record<string, unknown> = {};
    for (let i = 0; i < 80; i++) deep = { nested: deep };
    assert.equal(argumentsDigest(deep), "");
  });

  it("is empty, not a throw, for a value canonicalJson cannot walk", () => {
    // `JSON.stringify` renders `toJSON`'s result and never sees the BigInt, so
    // the runtime's grant key compares this argument value and a provider
    // request carries it; the canonical serializer walks own properties and
    // throws instead. A digest is audit metadata: not producing one must not
    // throw on the tool-call path, which runs before an operator is asked.
    const value = { payload: { toJSON: () => "ok", count: 10n } };
    assert.equal(typeof JSON.stringify(value), "string");
    assert.equal(argumentsDigest(value), "");
  });
});

describe("scopeValues", () => {
  it("keeps a declared identifier value", () => {
    assert.deepEqual(
      scopeValues({ issueId: "BIT-928", body: "x" }, ["issueId"]),
      { issueId: "BIT-928" },
    );
  });

  it("leaves out a value with a space", () => {
    assert.deepEqual(scopeValues({ issueId: "BIT 928" }, ["issueId"]), {});
  });

  it("leaves out a value longer than the pattern allows", () => {
    const long = `A${"a".repeat(128)}`;
    assert.equal(SCOPE_VALUE_PATTERN.test(long), false);
    assert.deepEqual(scopeValues({ issueId: long }, ["issueId"]), {});
  });

  it("matches a value's characters, not its meaning", () => {
    // The pattern admits `.`, `_`, `:`, `/` and `-` after the first character,
    // so a traversal-shaped value and a URL both pass it. That is the pattern
    // doing its job: it bounds the characters and the shape of a scoping value,
    // and what the value means is for the code that compares it against a
    // grant.
    assert.equal(SCOPE_VALUE_PATTERN.test("a/../../x"), true);
    assert.equal(SCOPE_VALUE_PATTERN.test("http://example.test/p"), true);
    // The fifth separator, and the only one this test would otherwise leave
    // asserted nowhere.
    assert.equal(SCOPE_VALUE_PATTERN.test("BIT-1002"), true);
    assert.equal(SCOPE_VALUE_PATTERN.test("-leading"), false,
      "the first character must be alphanumeric");
    assert.deepEqual(scopeValues({ child: "a/../../x" }, ["child"]), {
      child: "a/../../x",
    });
  });

  it("leaves out a non-string value", () => {
    assert.deepEqual(scopeValues({ issueId: 928 }, ["issueId"]), {});
  });

  it("leaves out an absent argument", () => {
    assert.deepEqual(scopeValues({}, ["issueId"]), {});
  });

  it("is empty when nothing is declared", () => {
    assert.deepEqual(scopeValues({ issueId: "BIT-928" }, undefined), {});
  });

  it("leaves out a value inherited from the prototype", () => {
    const inherited = Object.create({ issueId: "BIT-928" }) as Record<
      string,
      unknown
    >;
    assert.deepEqual(scopeValues(inherited, ["issueId"]), {});
  });

  it("leaves out an inherited member of Object.prototype", () => {
    // `toString` is identifier-shaped on paper, but it is not an argument the
    // call supplied.
    assert.deepEqual(scopeValues({}, ["toString"]), {});
  });

  it("keeps an own key named __proto__ as data", () => {
    // A declared name of `__proto__` is the case where an assignment would set
    // the returned record's prototype instead of adding an entry, so the value
    // would be dropped (or, for a non-string value, the record corrupted).
    const arguments_ = JSON.parse('{"__proto__":"BIT-928"}') as Record<
      string,
      unknown
    >;
    const scope = scopeValues(arguments_, ["__proto__"]);
    assert.deepEqual(Object.keys(scope), ["__proto__"]);
    assert.equal(Object.getOwnPropertyDescriptor(scope, "__proto__")?.value, "BIT-928");
    assert.equal(Object.getPrototypeOf(scope), Object.prototype);
  });

  it("keeps every valid own key it is given", () => {
    assert.deepEqual(
      scopeValues(
        { issueId: "BIT-928", child: "01JDQ4M3Z6", body: "not scoped" },
        ["issueId", "child", "body", "__proto__"],
      ),
      { issueId: "BIT-928", child: "01JDQ4M3Z6" },
    );
  });
});

describe("ACP tool kinds", () => {
  it("names the kinds the mapping covers", () => {
    assert.deepEqual(
      [...ACP_TOOL_KINDS].sort(),
      [
        "delete",
        "edit",
        "execute",
        "fetch",
        "move",
        "other",
        "read",
        "search",
        "switch_mode",
        "think",
      ],
    );
  });

  it("keeps a known kind and reports an unknown one as not supplied", () => {
    assert.equal(terminalAcpToolKind("read"), "read");
    assert.equal(terminalAcpToolKind("bogus"), "(not supplied)");
    assert.equal(terminalAcpToolKind(undefined), "(not supplied)");
  });

  it("names the contract's scoping limits", () => {
    assert.equal(MAX_SCOPE_ARGUMENTS, 4);
    assert.equal(POLICY_DECISION_VERSION, 1);
  });
});

// The decision record's projection onto the event's columns: the four examples
// the contract states, plus the column rules that apply to every record.
describe("policyDecisionEventFields", () => {
  const context: PolicyDecisionEventContext = {
    eventId: "EV-DECISION",
    sessionId: "01JDQ3SESSION",
    traceId: "trace-1",
    spanId: "span-decision",
    parentSpanId: "span-call",
    operatorPrincipalId: "operator",
    runner: { profile: "codex-chatgpt" },
  };

  /** A request with only what the projection reads. */
  function request(
    overrides: Partial<OperationRequest> = {},
  ): OperationRequest {
    return {
      version: POLICY_DECISION_VERSION,
      requestId: "01JDQ4M3Z6Y7N8P9Q0R1S2T3U4",
      point: "tool_call",
      callId: "call_8f2",
      actor: {
        principalId: "dyfj-agent",
        principalType: "agent",
        sessionId: "01JDQ3SESSION",
        route: "native",
        loopback: true,
        posture: "operator",
      },
      effects: ["write.external"],
      effectsSource: "command_declared",
      target: {
        resource: "command:mcp.linear.save_comment",
        commandId: "mcp.linear.save_comment",
        server: "linear",
        tool: "save_comment",
      },
      argsDigest: "9b1c",
      scope: {},
      ...overrides,
    };
  }

  /** A record from a request, a result and a resolution. */
  function record(
    overrides: Partial<DecisionRecord> = {},
  ): DecisionRecord {
    return {
      version: POLICY_DECISION_VERSION,
      request: request(),
      result: {
        requestId: "01JDQ4M3Z6Y7N8P9Q0R1S2T3U4",
        outcome: "allow",
        authority: "rule",
        basis: "policy:allow:operator-profile",
      },
      resolution: { kind: "none" },
      finalOutcome: "allow",
      finalBasis: "policy:allow:operator-profile",
      durationMs: 3,
      ...overrides,
    };
  }

  const grant: GrantScope = {
    kind: "arguments",
    commandId: "mcp.linear.save_comment",
    values: { issueId: "BIT-928" },
    expires: "session_end",
  };

  it("example 1: an operator grants a scoped MCP write for the session", () => {
    const fields = policyDecisionEventFields(
      record({
        request: request({
          actor: {
            principalId: "dyfj-agent",
            principalType: "agent",
            sessionId: "01JDQ3SESSION",
            route: "acp",
            runnerProfile: "codex-chatgpt",
            loopback: true,
            posture: "operator",
          },
          scope: { issueId: "BIT-928" },
        }),
        result: {
          requestId: "01JDQ4M3Z6Y7N8P9Q0R1S2T3U4",
          outcome: "ask",
          authority: "default",
          basis: "policy:ask:default",
          reason: "requires operator approval",
          grantOffer: grant,
        },
        resolution: {
          kind: "answered",
          verdict: "approved",
          answeredBy: "operator",
          grantCreated: grant,
        },
        finalBasis: "policy:allow:operator-approved-session-grant",
        durationMs: 6120,
      }),
      context,
    );
    assert.equal(fields.session_id, "01JDQ3SESSION");
    assert.equal(fields.trace_id, "trace-1");
    assert.equal(fields.span_id, "span-decision");
    assert.equal(fields.principal_id, "operator");
    assert.equal(fields.principal_type, "human");
    assert.equal(fields.action, "decide");
    assert.equal(fields.resource, "command:mcp.linear.save_comment");
    assert.equal(fields.authz_basis, "policy:allow:operator-approved-session-grant");
    assert.equal(fields.permission_verdict, "approved");
    assert.equal(fields.tool_name, "mcp.linear.save_comment");
    assert.equal(fields.tool_call_id, "call_8f2");
    assert.equal(fields.duration_ms, 6120);
    assert.equal(fields.runner_kind, undefined);
    assert.equal(fields.runner_profile, undefined);
    assert.equal(fields.runner_protocol, undefined);
  });

  it("example 2: an existing grant decides, nobody was asked", () => {
    const fields = policyDecisionEventFields(
      record({
        request: request({
          actor: {
            principalId: "dyfj-agent",
            principalType: "agent",
            sessionId: "01JDQ3SESSION",
            route: "acp",
            runnerProfile: "codex-chatgpt",
            loopback: true,
            posture: "operator",
          },
          scope: { issueId: "BIT-928" },
        }),
        result: {
          requestId: "01JDQ4M3Z6Y7N8P9Q0R1S2T3U4",
          outcome: "allow",
          authority: "grant",
          basis: "policy:allow:session-grant",
        },
        resolution: { kind: "none" },
        finalBasis: "policy:allow:session-grant",
        durationMs: 1,
      }),
      context,
    );
    assert.equal(fields.principal_id, "dyfj-workbench");
    assert.equal(fields.principal_type, "service");
    assert.equal(fields.action, "enforce");
    assert.equal(fields.permission_verdict, null);
    assert.equal(fields.resource, "command:mcp.linear.save_comment");
    assert.equal(fields.tool_name, "mcp.linear.save_comment");
    assert.equal(fields.tool_call_id, "call_8f2");
  });

  it("example 3: an ACP permission denied with no approver attached", () => {
    const fields = policyDecisionEventFields(
      record({
        request: request({
          point: "agent_permission",
          callId: "acp-permission-2",
          effects: ["run.unsandboxed"],
          effectsSource: "agent_declared",
          target: { resource: "acp:execute", acpKind: "execute" },
          argsDigest: "41aa",
        }),
        result: {
          requestId: "01JDQ4M3Z6Y7N8P9Q0R1S2T3U4",
          outcome: "deny",
          authority: "rule",
          basis: "policy:deny:agent-permission-no-approver",
          reason: "no operator is attached to answer this request",
        },
        resolution: { kind: "none" },
        finalOutcome: "deny",
        finalBasis: "policy:deny:agent-permission-no-approver",
        durationMs: 0,
      }),
      context,
    );
    assert.equal(fields.principal_id, "dyfj-workbench");
    assert.equal(fields.principal_type, "service");
    assert.equal(fields.action, "enforce");
    assert.equal(fields.resource, "acp:execute");
    assert.equal(fields.authz_basis, "policy:deny:agent-permission-no-approver");
    assert.equal(fields.permission_verdict, null);
    // ACP only: the runner columns say which route answered.
    assert.equal(fields.runner_kind, "external_agent");
    assert.equal(fields.runner_profile, "codex-chatgpt");
    assert.equal(fields.runner_protocol, "acp");
    assert.equal(fields.tool_name, null);
    assert.equal(fields.tool_call_id, "acp-permission-2");
  });

  it("example 4: a workspace read nobody was asked about", () => {
    const fields = policyDecisionEventFields(
      record({
        request: request({
          callId: "call_read_1",
          effects: ["read.local"],
          target: { resource: "command:read_file", commandId: "read_file" },
        }),
        result: {
          requestId: "01JDQ4M3Z6Y7N8P9Q0R1S2T3U4",
          outcome: "allow",
          authority: "rule",
          basis: "policy:allow:read-only-local",
        },
        resolution: { kind: "none" },
        finalBasis: "policy:allow:read-only-local",
        durationMs: 0,
      }),
      context,
    );
    assert.equal(fields.principal_id, "dyfj-workbench");
    assert.equal(fields.principal_type, "service");
    assert.equal(fields.action, "enforce");
    assert.equal(fields.resource, "command:read_file");
    assert.equal(fields.permission_verdict, null);
    assert.equal(fields.tool_name, "read_file");
    assert.equal(fields.tool_call_id, "call_read_1");
  });

  it("a cancelled turn records a cancelled verdict from the policy", () => {
    const fields = policyDecisionEventFields(
      record({
        result: {
          requestId: "01JDQ4M3Z6Y7N8P9Q0R1S2T3U4",
          outcome: "ask",
          authority: "default",
          basis: "policy:ask:default",
        },
        resolution: { kind: "cancelled" },
        finalOutcome: "deny",
        finalBasis: "policy:deny:approval-denied",
      }),
      context,
    );
    assert.equal(fields.permission_verdict, "cancelled");
    assert.equal(fields.principal_id, "dyfj-workbench");
    assert.equal(fields.principal_type, "service");
    assert.equal(fields.action, "enforce");
  });

  it("an operator's denial is theirs, not the policy's", () => {
    const fields = policyDecisionEventFields(
      record({
        result: {
          requestId: "01JDQ4M3Z6Y7N8P9Q0R1S2T3U4",
          outcome: "ask",
          authority: "default",
          basis: "policy:ask:default",
        },
        resolution: {
          kind: "answered",
          verdict: "denied",
          answeredBy: "operator",
        },
        finalOutcome: "deny",
        finalBasis: "policy:deny:approval-denied",
      }),
      context,
    );
    assert.equal(fields.permission_verdict, "denied");
    assert.equal(fields.principal_id, "operator");
    assert.equal(fields.principal_type, "human");
    assert.equal(fields.action, "decide");
  });

  it("an unavailable approver answers as the policy, not a person", () => {
    const fields = policyDecisionEventFields(
      record({
        result: {
          requestId: "01JDQ4M3Z6Y7N8P9Q0R1S2T3U4",
          outcome: "ask",
          authority: "default",
          basis: "policy:ask:default",
        },
        resolution: { kind: "answered", verdict: "denied", answeredBy: "policy" },
        finalOutcome: "deny",
        finalBasis: "policy:deny:approval-denied",
      }),
      context,
    );
    assert.equal(fields.permission_verdict, "denied");
    assert.equal(fields.principal_id, "dyfj-workbench");
    assert.equal(fields.principal_type, "service");
    assert.equal(fields.action, "enforce");
  });

  it("carries the record as canonical JSON in content", () => {
    const decided = record();
    const fields = policyDecisionEventFields(decided, context);
    assert.equal(fields.content, canonicalJson(decided));
  });

  it("clears request.scope past 16 KiB and keeps the grant copies", () => {
    // A record just over the limit is still readable: `request.scope` goes, the
    // one field the fit may take, and everything else stays. The grant copies
    // are what the decision offered and made, so they survive unchanged.
    // `argsDigest` carries the padding, and the projection does not interpret
    // it.
    const scoped = request({ scope: { issueId: "BIT-928" }, argsDigest: "" });
    const sized = (scope: Record<string, string>): number => Buffer.from(
      canonicalJson(record({
        request: { ...scoped, scope },
        result: {
          requestId: "01JDQ4M3Z6Y7N8P9Q0R1S2T3U4",
          outcome: "ask",
          authority: "default",
          basis: "policy:ask:default",
          grantOffer: grant,
        },
        resolution: {
          kind: "answered",
          verdict: "approved",
          answeredBy: "operator",
          grantCreated: grant,
        },
        finalBasis: "policy:allow:operator-approved-session-grant",
      })) as string,
    ).byteLength;
    const saved = sized({ issueId: "BIT-928" }) - sized({});
    assert.ok(saved > 1, "the scope is what takes the record over the limit");
    const decided = record({
      request: request({ scope: { issueId: "BIT-928" }, argsDigest: "" }),
      result: {
        requestId: "01JDQ4M3Z6Y7N8P9Q0R1S2T3U4",
        outcome: "ask",
        authority: "default",
        basis: "policy:ask:default",
        grantOffer: grant,
      },
      resolution: {
        kind: "answered",
        verdict: "approved",
        answeredBy: "operator",
        grantCreated: grant,
      },
      finalBasis: "policy:allow:operator-approved-session-grant",
    });
    const body = "x".repeat(
      16 * 1024 - sized({}) - Math.floor(saved / 2),
    );
    const overCap = {
      ...decided,
      request: { ...decided.request, argsDigest: body },
    };
    assert.ok(
      Buffer.byteLength(canonicalJson(overCap) as string, "utf8") > 16 * 1024,
      "the whole record is over the limit",
    );
    const fields = policyDecisionEventFields(overCap, context);
    const stored = JSON.parse(fields.content as string) as DecisionRecord;
    assert.deepEqual(stored.request.scope, {});
    assert.equal(stored.request.argsDigest, body);
    assert.equal(stored.finalBasis, "policy:allow:operator-approved-session-grant");
    assert.deepEqual(stored.result.outcome === "ask" ? stored.result.grantOffer : undefined, grant);
    assert.deepEqual(
      stored.resolution.kind === "answered"
        ? stored.resolution.grantCreated
        : undefined,
      grant,
    );
    assert.ok(
      Buffer.byteLength(fields.content as string, "utf8") <= 16 * 1024,
      "the fitted record stays inside the limit",
    );
  });

  it("refuses a fitted record over 16 KiB, measuring UTF-8 bytes", () => {
    // The limit is bytes, not characters. Multibyte padding leaves the whole
    // serialized record under 16,384 UTF-16 code units while its UTF-8 encoding
    // is over 16 KiB, and the fitted copy without its scope is over too, so the
    // refusal's figure is the fitted copy's and not the whole record's.
    const scoped = request({ argsDigest: "", scope: { issueId: "BIT-928" } });
    const decided = (argsDigest: string): DecisionRecord =>
      record({ request: { ...scoped, argsDigest } });
    const body = "€".repeat(
      16 * 1024 - (canonicalJson(decided("")) as string).length - 1,
    );
    const whole = canonicalJson(decided(body)) as string;
    assert.ok(whole.length < 16 * 1024, "under the limit in UTF-16 code units");
    const wholeBytes = Buffer.byteLength(whole, "utf8");
    assert.ok(wholeBytes > 16 * 1024, "over the limit in UTF-8 bytes");
    const fitted = canonicalJson({
      ...decided(body),
      request: { ...decided(body).request, scope: {} },
    }) as string;
    const fittedBytes = Buffer.byteLength(fitted, "utf8");
    assert.ok(fittedBytes > 16 * 1024, "still over the limit without its scope");
    assert.throws(() => {
      policyDecisionEventFields(decided(body), context);
    }, (error: unknown) => {
      assert.ok(error instanceof DecisionRecordTooLargeError);
      // The fitted record serialized, so the figure it was refused at is real.
      assert.equal(error.bytes, fittedBytes);
      assert.notEqual(error.bytes, wholeBytes);
      assert.match(error.message, /16 KiB/);
      return true;
    });
  });

  it("refuses a whole record the serializer will not serialize", () => {
    // The fallback is for a record that measured over 16 KiB, not for one with
    // no measurement at all. Two 40 Ki scope values exceed the serializer's
    // 64 Ki-character budget together, so the record is refused as a budget
    // failure rather than retried without its scope.
    const scoped = {
      a: "x".repeat(40 * 1024),
      b: "y".repeat(40 * 1024),
    };
    const decided = record({ request: request({ scope: scoped }) });
    assert.equal(canonicalJson(decided), undefined);
    assert.throws(() => {
      policyDecisionEventFields(decided, context);
    }, (error: unknown) => {
      assert.ok(error instanceof DecisionRecordTooLargeError);
      assert.equal(error.bytes, undefined);
      assert.match(error.message, /canonical-JSON budget/);
      return true;
    });
  });

  it("reports a budget-exhausted record as such, with no byte figure", () => {
    const tooDeep: Record<string, unknown> = {};
    let nested: Record<string, unknown> = tooDeep;
    for (let i = 0; i < 70; i++) {
      const next: Record<string, unknown> = {};
      nested.next = next;
      nested = next;
    }
    assert.throws(() => {
      policyDecisionEventFields(
        record({
          request: request({
            argsDigest: "x",
            scope: {},
            filler: tooDeep,
          } as Partial<OperationRequest>),
        }),
        context,
      );
    }, (error: unknown) => {
      assert.ok(error instanceof DecisionRecordTooLargeError);
      assert.equal(error.bytes, undefined);
      assert.match(error.message, /canonical-JSON budget/);
      return true;
    });
  });

  it("leaves runner columns absent on a native tool call", () => {
    const fields = policyDecisionEventFields(record(), context);
    assert.equal("runner_kind" in fields, false);
    assert.equal("runner_profile" in fields, false);
    assert.equal("runner_protocol" in fields, false);
  });
});
