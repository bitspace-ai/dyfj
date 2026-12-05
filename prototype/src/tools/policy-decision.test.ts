// Tests for the deterministic mappings onto the decision contract
// (`contract/policy-decision.ts`). One test per row of each mapping table the
// contract states, plus the ordering, digest and scoping rules. Every assertion
// here is a run-time check of what a function returns; what the contract's types
// require is pinned by the typecheck in `contract/policy-decision.test.ts`.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type DecisionAuthority,
  MAX_SCOPE_ARGUMENTS,
  OPERATION_EFFECTS,
  POLICY_DECISION_VERSION,
  SCOPE_VALUE_PATTERN,
} from "../contract/policy-decision.ts";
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
  // Every entry of the mapping's table: nineteen bases, counted below so a row
  // deleted here fails rather than quietly narrowing the coverage. A basis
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
    ["policy:deny:invalid-arguments", "rule"],
    ["policy:deny:unknown-command", "rule"],
    ["policy:deny:envelope-limit", "rule"],
    ["policy:deny:precheck", "rule"],
    ["policy:deny:unsandboxed-without-reason", "rule"],
    ["policy:deny:unsandboxed-headless", "rule"],
  ];
  it("covers every basis the mapping classifies", () => {
    assert.equal(rows.length, 19);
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
