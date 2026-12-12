// The evidence a plan prepares beside its key (`decide-tool-call.ts`): the
// contract form of the grant an approval would offer, and the digest an
// `exact_call` offer carries. Audit metadata is not authority - a value the
// canonical serializer refuses, or a record whose own rendering is not the
// rendering the key compared, must still reach the operator.
//
// The decision itself is in `decide-tool-call.test.ts`; the stateful inputs a
// plan reads only once are in `decide-tool-call-once.test.ts`.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { ask, call, command, session } from "../../testing/builders/tool-call.ts";
import { MAX_CANONICAL_JSON_CHARACTERS } from "../kernel/mod.ts";
import { canonicalJson } from "../kernel/canonical-json.ts";
import { argumentsDigest } from "./policy-decision.ts";
import { planToolCallDecision, sessionGrantKey } from "./decide-tool-call.ts";

describe("planToolCallDecision: arguments the audit metadata cannot digest", () => {
  // The planner prepares the contract form of the grant an approval would
  // store, and an `exact_call` offer carries a digest of the arguments. The
  // runtime's own key compares with `JSON.stringify`, so a value it renders but
  // the canonical serializer refuses must not stop the call reaching the
  // operator: before this module the planner did not exist, and the call went
  // straight to the prompt. Producing audit metadata is not authority to deny.
  const undigestable = () => ({
    command: "ls",
    // `JSON.stringify` sees `toJSON`'s result; the canonical serializer walks
    // the object's own properties instead and meets the BigInt.
    payload: { toJSON: () => "ok", count: 10n },
  });

  it("still asks, and offers the grant, for a command with no declared scoping", () => {
    const plan = planToolCallDecision(
      command(),
      call(undigestable()),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(plan.outcome, "ask");
    assert.ok(plan.grantKey !== undefined, "the key still makes it grantable");
    assert.equal(plan.grantOffer?.kind, "exact_call");
  });

  it("digests the values the key compared, not the value the serializer refuses", () => {
    // The key compares each argument as `JSON.stringify` rendered it, which for
    // this payload is `"ok"`. The digest is taken from that rendered selection,
    // so it is a real digest of what a grant of this call actually covers - not
    // `""` and not a digest of the live object the key never compared.
    const plan = planToolCallDecision(
      command(),
      call(undigestable()),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.ok(plan.grantKey !== undefined);
    const compared = JSON.parse(plan.grantKey)[1] as unknown;
    assert.equal(plan.grantOffer?.argsDigest, argumentsDigest(compared));
    assert.equal(plan.grantOffer?.argsDigest?.length, 64);
  });

  it("carries the empty digest when the compared values are over the serializer's budget", () => {
    // `argsDigest: ""` is the contract's own value for arguments it cannot
    // compare, so the offer says exactly that rather than dropping the field an
    // `exact_call` grant is expected to carry (`contract/policy-decision.ts`).
    // The rendered text here is past `MAX_CANONICAL_JSON_CHARACTERS`, which is
    // the one case where the compared values themselves are incomparable.
    const plan = planToolCallDecision(
      command(),
      call({ command: "x".repeat(70_000) }),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.ok(plan.grantKey !== undefined, "the key still makes it grantable");
    assert.equal(
      plan.grantOffer?.argsDigest,
      "",
      "an empty digest, not a digest of something else",
    );
  });

  it("never parses an exact call's argument slot past the canonical budget", () => {
    // An `exact_call` digest of a slot the canonical serializer will refuse is
    // `""` whatever the slot says, so parsing the slot first buys nothing: it
    // materializes the whole argument tree only to have the digest decline it.
    // Both shapes of oversized content are covered, because the bound counts
    // content rather than text: an argument written plainly, and one written
    // with an escape per character, whose decoded length is what decides it.
    // The key - `JSON.stringify`'s own text, as main built it - still makes the
    // call grantable either way.
    const payloads: ReadonlyArray<readonly [string, string]> = [
      ["plain text", "x".repeat(4_000_000)],
      ["an escaped newline per character", "\n".repeat(4_000_000)],
    ];
    for (const [label, payload] of payloads) {
      assert.ok(
        payload.length > MAX_CANONICAL_JSON_CHARACTERS,
        `${label}: the content is past the budget`,
      );
      const parses = mock.method(JSON, "parse");
      try {
        const plan = planToolCallDecision(
          command(),
          call({ payload }),
          ask("policy:ask:default"),
          undefined,
          session(),
        );
        assert.equal(plan.outcome, "ask");
        assert.ok(plan.grantKey !== undefined, "the key still makes it grantable");
        assert.equal(plan.grantOffer?.argsDigest, "");
        assert.equal(
          parses.mock.callCount(),
          0,
          `${label}: the oversized slot is not parsed`,
        );
      } finally {
        parses.mock.restore();
      }
    }
  });

  it("digests the values when a long slot's own text is not its content", () => {
    // The slot's length is not the size the canonical serializer works on:
    // `JSON.stringify` renders a raw JSON number verbatim, so a number written
    // as `1.` followed by thousands of zeros is a long slot that parses to the
    // number 1 and canonically renders as `1`. A guard that measured the slot's
    // length alone would call this over budget and report `""` where a real
    // digest exists, so the guard measures the slot's string content instead.
    const raw = (text: string): unknown =>
      (JSON as unknown as { rawJSON(value: string): unknown }).rawJSON(text);
    const arguments_ = { payload: raw(`1.${"0".repeat(65_536)}`) };
    const parsed = { payload: 1 };
    assert.equal(argumentsDigest(parsed).length, 64, "the fixture can be digested");
    assert.ok(
      JSON.stringify(arguments_).length > MAX_CANONICAL_JSON_CHARACTERS,
      "the slot's own text is past the budget",
    );

    const plan = planToolCallDecision(
      command(),
      call(arguments_),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(plan.outcome, "ask");
    assert.equal(
      plan.grantOffer?.argsDigest,
      argumentsDigest(parsed),
      "the digest of the values, not of the slot's text",
    );
    assert.ok(
      plan.grantKey?.includes('"payload":1.000'),
      "the key still compares the text main compared",
    );
  });

  it("still digests a slot made long by escapes rather than by content", () => {
    // The other direction of the same distinction: a string can be written with
    // an escape for every character, so its slot is six times its content and
    // past the budget in text while its decoded content is far under it. The
    // bound counts decoded characters and skips escapes, so this slot is parsed
    // and digested normally instead of being reported as `""`.
    const raw = (text: string): unknown =>
      (JSON as unknown as { rawJSON(value: string): unknown }).rawJSON(text);
    const arguments_ = { payload: raw(`"${"\\u0041".repeat(20_000)}"`) };
    const parsed = JSON.parse(JSON.stringify(arguments_)) as unknown;
    assert.ok(
      JSON.stringify(arguments_).length > MAX_CANONICAL_JSON_CHARACTERS,
      "the slot's own text is past the budget",
    );
    assert.ok(
      canonicalJson(parsed) !== undefined,
      "the values themselves are within the budget",
    );

    const plan = planToolCallDecision(
      command(),
      call(arguments_),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(
      plan.grantOffer?.argsDigest,
      argumentsDigest(parsed),
      "a real digest of the values the key compared",
    );
    assert.equal(plan.grantOffer?.argsDigest?.length, 64);
  });

  it("parses an exact call's slot that is exactly the canonical budget", () => {
    // The budget is a ceiling, not a limit to stay under: a slot of exactly
    // `MAX_CANONICAL_JSON_CHARACTERS` characters is one the canonical
    // serializer can still produce, so the guard must not refuse it.
    const arguments_ = { command: "x".repeat(MAX_CANONICAL_JSON_CHARACTERS - 14) };
    assert.equal(
      JSON.stringify(arguments_).length,
      MAX_CANONICAL_JSON_CHARACTERS,
      "the slot is exactly at the budget",
    );
    const parses = mock.method(JSON, "parse");
    try {
      const plan = planToolCallDecision(
        command(),
        call(arguments_),
        ask("policy:ask:default"),
        undefined,
        session(),
      );
      assert.equal(parses.mock.callCount(), 1, "the slot is parsed once");
      assert.equal(
        plan.grantOffer?.argsDigest,
        argumentsDigest(arguments_),
        "a real digest of the values the key compared",
      );
      assert.equal(plan.grantOffer?.argsDigest?.length, 64);
    } finally {
      parses.mock.restore();
    }
  });

  it("still keeps a scoped grant's values when its slot is over the budget", () => {
    // The shortcut is an `exact_call` one. An `arguments` offer states the
    // declared values it covers, so its slot is read whatever its size: a large
    // argument the command does not scope on cannot empty the offer. Both names
    // are declared, so the oversized value is inside the selection and the slot
    // really is over the budget - asserted, not assumed - while the small
    // declared value comes through beside it.
    const arguments_ = { child: "BIT-1005", payload: "x".repeat(70_000) };
    const plan = planToolCallDecision(
      command({ grantArguments: ["child", "payload"] }),
      call(arguments_),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(plan.grantOffer?.kind, "arguments");
    assert.ok(
      (plan.grantKey?.length ?? 0) > MAX_CANONICAL_JSON_CHARACTERS,
      "the selected slot is over the budget",
    );
    assert.equal(plan.grantOffer?.values.child, "BIT-1005");
    assert.equal(plan.grantOffer?.values.payload, undefined);
    assert.equal(plan.grantOffer?.argsDigest, undefined);
  });

  it("still matches a held grant and still asks without one", () => {
    // The key is what the runtime matches, and it is built with `JSON.stringify`
    // alone, so a value the digest cannot cover is still one a grant covers.
    const context = session();
    const first = planToolCallDecision(
      command(),
      call(undigestable()),
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.ok(first.grantKey !== undefined);
    context.held.add(first.grantKey);
    const granted = planToolCallDecision(
      command(),
      call(undigestable()),
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.equal(granted.outcome, "allow");
    assert.equal(granted.basis, "policy:allow:session-grant");
  });

  it("is unaffected for a command with declared scoping, which carries no digest", () => {
    const plan = planToolCallDecision(
      command({ grantArguments: ["child"] }),
      call({ child: "BIT-1005", payload: undigestable().payload }),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(plan.outcome, "ask");
    assert.equal(plan.grantOffer?.kind, "arguments");
    assert.equal(plan.grantOffer?.argsDigest, undefined);
  });
});

describe("planToolCallDecision: the grant tuple renders the argument slot", () => {
  // The key the runtime matches has always been the array
  // `JSON.stringify([commandId, arguments, scope])`, and an array renders each
  // element on its own. A record whose own `toJSON` declines to answer is
  // `null` in that slot; rendering the record on its own would instead produce
  // the text `undefined`, which is not the value anything compared. Planning
  // renders the tuple once, keeps that text as the key, and reads its evidence
  // back out of the same slot.
  function recordWithToJSON(answer: () => unknown): Record<string, unknown> {
    const arguments_: Record<string, unknown> = { command: "ls" };
    Object.defineProperty(arguments_, "toJSON", {
      value: answer,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    return arguments_;
  }

  it("keeps the key's own rendering when the record's toJSON declines", () => {
    // `JSON.stringify` answers `undefined` for a root value whose `toJSON`
    // yields nothing, and `null` for the same value as an array element. The
    // grant key is the array, so `null` is the slot it compared.
    const arguments_ = recordWithToJSON(() => undefined);
    assert.equal(sessionGrantKey(call(arguments_)), '["bash",null]');

    const plan = planToolCallDecision(
      command(),
      call(arguments_),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(plan.grantKey, '["bash",null]', "the key main produced");
    assert.equal(plan.outcome, "ask");
    assert.equal(plan.grantOffer?.kind, "exact_call");
    assert.equal(
      plan.grantOffer?.argsDigest,
      argumentsDigest(null),
      "the digest describes the slot the key compared",
    );
  });

  it("leaves a slot the record renders itself unchanged", () => {
    // The hook answers with something it can render, so the tuple's slot and a
    // root render agree. This is the control: the fix changes the declining
    // case only.
    const arguments_ = recordWithToJSON(() => "1");
    assert.equal(sessionGrantKey(call(arguments_)), '["bash","1"]');
    const plan = planToolCallDecision(
      command(),
      call(arguments_),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(plan.grantKey, '["bash","1"]');
    assert.equal(plan.grantOffer?.argsDigest, argumentsDigest("1"));
  });
});
