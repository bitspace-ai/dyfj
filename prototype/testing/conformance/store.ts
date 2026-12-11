// Conformance suite for the `Store` port (`src/store/`).
//
// `MemoryStore` runs it in the unit lane; `DoltStore` runs it in the isolated
// Dolt integration lane, each case against its own fresh database. Both must
// agree: a fake that diverges from Dolt is a failing test
// (`specs/03-testing.md` section 5).
//
// Covered: a behavioral case for every reader method (commit -> read
// round-trip, filters, ordering, visibility scoping, spend sums); the journal
// cases (atomicity, including a failing projector; no update or delete path
// for events; every unjournaled mutation kind declared; projector
// determinism); and memory clearance for loopback, non-loopback and MCP stdio
// consumers.

import { captureRejection } from "../assertions/captured.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decisionEvaluatedEvent,
  type EventInsert,
  type EventType,
  EVENT_TYPE_VALUES,
  MCP_STDIO_MEMORY_CLEARANCE,
  MEMORY_VISIBILITY_ALL,
  memoryClearanceFor,
  type MemoryStoreSeed,
  type Projector,
  type Store,
  type TextRow,
  UndeclaredMutationError,
  UNJOURNALED_MUTATION_KINDS,
  type UnjournaledMutation,
  type UnjournaledMutationKind,
} from "../../src/store/mod.ts";

export interface StoreConformanceSubject {
  name: string;
  /** A fresh, empty store holding only `seed`. */
  make(
    seed: MemoryStoreSeed,
    options?: { projectors?: readonly Projector[] },
  ): Promise<Store>;
  /** Release everything `make` created for this store. */
  dispose(store: Store): Promise<void>;
  /** Wait until the store's clock has moved past every earlier write. */
  tick(): Promise<void>;
}

let counter = 0;
function id(prefix: string): string {
  counter += 1;
  return `${prefix}${String(counter).padStart(6, "0")}`;
}

export function event(fields: Partial<EventInsert> = {}): EventInsert {
  return {
    event_id: id("EV"),
    session_id: "S1",
    event_type: "session_start",
    trace_id: "trace",
    span_id: "span",
    principal_id: "operator",
    principal_type: "human",
    action: "start",
    resource: "workbench_session",
    authz_basis: "test",
    ...fields,
  };
}

/** The two evaluation records a shadow gate writes, as one fixture. */
export const DECISION_EVALUATED_CONTENT = {
  /** A completed evaluation: usage, question versions, the full answer set. */
  ok: {
    mode: "shadow",
    hook_point: "pre_turn",
    question_versions: { needs_frontier: "c".repeat(64) },
    state_sha256: "a".repeat(64),
    state_bytes: 4120,
    status: "ok",
    answers: {
      needs_frontier: { type: "predicate", probability: 0.31 },
      blast_radius: {
        type: "score",
        score: 1.43,
        probabilities: { "0": 0.3, "1": 0.4, "2": 0.3 },
      },
    },
  },
  /** A failed evaluation: the classified error, no figures, no answers. */
  error: {
    mode: "shadow",
    hook_point: "post_tool",
    question_versions: { loop_stalled: "d".repeat(64) },
    state_sha256: "b".repeat(64),
    state_bytes: 900,
    status: "error",
    error_class: "timeout",
  },
} as const;

/** The two rows built from `DECISION_EVALUATED_CONTENT`, ids left to assign. */
export function decisionEvaluatedFixtureEvents(sessionId: string) {
  const ok = decisionEvaluatedEvent({
    event_id: id("EV"),
    session_id: sessionId,
    trace_id: "trace",
    span_id: "span",
    parent_span_id: "parent",
    principal_id: "dyfj-workbench",
    principal_type: "service",
    action: "evaluate",
    resource: "pre_turn",
    authz_basis: "decision:shadow",
    model_id: "jev-1.14.0",
    provider: "typesafe-jev",
    api: "systemone",
    tokens_input: 4120,
    tokens_output: 190,
    cost_total: 0.000173,
    duration_ms: 240,
    content: JSON.stringify(DECISION_EVALUATED_CONTENT.ok),
  });
  const failed = decisionEvaluatedEvent({
    event_id: id("EV"),
    session_id: sessionId,
    trace_id: "trace",
    span_id: "span",
    principal_id: "dyfj-workbench",
    principal_type: "service",
    action: "evaluate",
    resource: "post_tool",
    authz_basis: "decision:shadow",
    model_id: "jev-latest",
    provider: "typesafe-jev",
    api: "systemone",
    provider_error_class: "timeout",
    content: JSON.stringify(DECISION_EVALUATED_CONTENT.error),
  });
  return { ok, failed };
}

/**
 * Commit the two evaluation fixtures to `store` and hand them back: the
 * conformance case reads them through the port, and the `DoltStore`
 * integration case reads `resource` straight from the row, a column the port
 * does not return.
 */
export async function commitDecisionEvaluatedFixtures(
  store: Store,
  sessionId: string,
) {
  const { ok, failed } = decisionEvaluatedFixtureEvents(sessionId);
  await store.journal.commit({ events: [ok, failed] });
  return { ok, failed };
}

function sessionInsert(
  sessionId: string,
  fields: Partial<UnjournaledMutation & { kind: "session_insert" }> = {},
): UnjournaledMutation {
  return {
    kind: "session_insert",
    sessionId,
    slug: `slug-${sessionId}`,
    sessionName: null,
    taskDescription: `task ${sessionId}`,
    status: "active",
    mode: "interactive",
    workspace: null,
    content: null,
    progressDone: 0,
    progressTotal: 0,
    ...fields,
  } as UnjournaledMutation;
}

/** The memory rows every clearance case reads, one per visibility class. */
export const MEMORY_FIXTURE: MemoryStoreSeed["memories"] = [
  {
    memory_id: "mem_private",
    slug: "fixture_user_private",
    type: "user",
    visibility: "private",
    inject: "always",
    name: "Private User",
    description: "private row",
    content: "private content",
  },
  {
    memory_id: "mem_shareable",
    slug: "fixture_feedback_shareable",
    type: "feedback",
    visibility: "shareable",
    inject: "index",
    name: "Shareable Feedback",
    description: "shareable row",
    content: "shareable content",
  },
  {
    memory_id: "mem_client_safe",
    slug: "fixture_reference_client_safe",
    type: "reference",
    visibility: "client_safe",
    inject: "index",
    name: "Client Safe Reference",
    description: "client-safe row",
    content: "client-safe content",
  },
  {
    memory_id: "mem_public",
    slug: "fixture_project_public",
    type: "project",
    visibility: "public",
    inject: "always",
    name: "Public Project",
    description: "public row",
    content: "public content",
  },
  {
    memory_id: "mem_public_never",
    slug: "fixture_user_public_never",
    type: "user",
    visibility: "public",
    inject: "never",
    name: "Public Never",
    description: "never-injected row",
    content: "never content",
  },
];

const MODEL_FIXTURE: MemoryStoreSeed["models"] = [
  {
    slug: "zeta-local",
    display_name: "Zeta Local",
    provider: "ollama",
    api: "openai-completions",
    base_url: "http://localhost:11434/v1",
    tier: 0,
    context_window: 32768,
    max_output_tokens: 4096,
    capabilities: ["text", "code"],
    architecture: "moe",
    total_params_b: 36,
    active_params_b: 3,
    recommended_quant: "Q4_K_M",
    resident_ram_gib: 24,
  },
  {
    slug: "alpha-local",
    display_name: "Alpha Local",
    provider: "ollama",
    api: "openai-completions",
    base_url: "http://localhost:11434/v1",
    tier: 0,
    context_window: 8192,
    max_output_tokens: 2048,
    capabilities: ["text"],
  },
  {
    slug: "hosted",
    display_name: "Hosted",
    provider: "anthropic",
    api: "anthropic-messages",
    tier: 2,
    context_window: 200000,
    max_output_tokens: 8192,
    cost_input: 3,
    cost_output: 15.5,
    cost_cache_read: 0.3,
    cost_cache_write: 3.75,
    capabilities: ["text", "tools"],
    reasoning_effort_control: true,
  },
  {
    slug: "retired",
    display_name: "Retired",
    provider: "ollama",
    api: "openai-completions",
    tier: 0,
    context_window: 1,
    max_output_tokens: 1,
    capabilities: [],
    active: false,
  },
];

const PROMPT_FIXTURE: MemoryStoreSeed["prompts"] = [
  {
    slug: "companion-base",
    display_name: "Companion",
    kind: "base",
    content: "active prompt",
  },
  {
    slug: "retired-prompt",
    display_name: "Retired",
    kind: "base",
    content: "inactive prompt",
    active: false,
  },
];

/** A projector for tests: `session_start` upserts a session row. */
function sessionStartProjector(): Projector {
  return {
    name: "test-session-start",
    table: "sessions",
    key: (e) => e.event_type === "session_start" ? String(e.session_id) : null,
    project: (current, e) => ({
      session_id: String(e.session_id),
      slug: current?.slug || `projected-${String(e.session_id)}`,
      task_description: String(e.content ?? ""),
      status: "active",
      progress_done: Number(current?.progress_done || 0) + 1,
    }),
  };
}

function failingProjector(): Projector {
  return {
    name: "test-failing",
    table: "sessions",
    key: (e) => e.event_type === "session_start" ? String(e.session_id) : null,
    project: () => {
      throw new Error("projector failed");
    },
  };
}

function withoutTimestamps(row: TextRow | null): TextRow | null {
  if (row === null) return null;
  const { created_at: _c, updated_at: _u, ...rest } = row;
  return rest;
}

export function storeConformance(subject: StoreConformanceSubject): void {
  const run = (
    label: string,
    body: (store: Store) => Promise<void>,
    options: {
      seed?: MemoryStoreSeed;
      projectors?: readonly Projector[];
    } = {},
  ) => {
    test(`Store conformance (${subject.name}): ${label}`, async () => {
      const store = await subject.make(options.seed ?? {}, {
        projectors: options.projectors,
      });
      try {
        await body(store);
      } finally {
        await subject.dispose(store);
      }
    });
  };
  const commitEvents = (store: Store, ...events: EventInsert[]) =>
    store.journal.commit({ events });

  // ─── journal ───────────────────────────────────────────────────────────────

  run(
    "a committed event reads back, rendered as the driver renders it",
    async (store) => {
      const e = event({
        event_type: "tool_call",
        content: "hello",
        cost_total: 0.25,
        tokens_input: 42,
        tool_is_error: true,
        parent_is_remote: false,
        tool_arguments: JSON.stringify({
          zeta: 1,
          a: "x",
          nested: { bb: [1, 2], a: true },
        }),
        runner_capabilities: JSON.stringify(["text", "code"]),
        model_id: null,
      });
      const receipt = await commitEvents(store, e);
      assert.deepStrictEqual(receipt, {
        eventIds: [String(e.event_id)],
        mutations: 0,
      });
      assert.ok(await store.events.exists(String(e.event_id)));
      assert.ok(!(await store.events.exists("missing")));
      assert.deepStrictEqual(await store.events.countBySession("S1"), 1);
      assert.deepStrictEqual(await store.events.countBySession("other"), 0);
      const [row] = await store.events.bySession({
        sessionId: "S1",
        limit: 10,
        order: "asc",
      });
      assert.ok(row !== undefined);
      assert.deepStrictEqual(row.event_id, e.event_id);
      assert.deepStrictEqual(row.event_type, "tool_call");
      assert.deepStrictEqual(row.content, "hello");
      assert.deepStrictEqual(row.cost_total, "0.250000");
      assert.deepStrictEqual(row.tokens_input, "42");
      assert.deepStrictEqual(row.tool_is_error, "1");
      assert.deepStrictEqual(row.parent_is_remote, "0");
      assert.deepStrictEqual(
        row.tool_arguments,
        '{"a": "x", "zeta": 1, "nested": {"a": true, "bb": [1, 2]}}',
      );
      assert.deepStrictEqual(row.runner_capabilities, '["text", "code"]');
      assert.deepStrictEqual(row.model_id, "");
      assert.deepStrictEqual(row.trace_flags, "");
      assert.ok(!Number.isNaN(Date.parse(row.created_at!)));
    },
  );

  run(
    "a decision_evaluated event round-trips its typed columns and content",
    async (store) => {
      // One row from each of the two shapes a shadow evaluation writes, built
      // through the builder so the type is the DDL's. Neither carries
      // `decisionId`: a `pre_turn` or `post_tool` evaluation judges a turn
      // rather than one permission request, so a producer leaves that
      // optional link out. The fixtures are shared with the `DoltStore`
      // integration case that pins the stored `resource`.
      const okContent = DECISION_EVALUATED_CONTENT.ok;
      const errorContent = DECISION_EVALUATED_CONTENT.error;
      await commitDecisionEvaluatedFixtures(store, "S1");
      const rows = await store.events.bySession({
        sessionId: "S1",
        limit: 10,
        order: "asc",
      });
      const [first, second] = rows;
      assert.deepStrictEqual(
        [first!.event_type, second!.event_type],
        ["decision_evaluated", "decision_evaluated"],
      );
      // The evaluation's own columns: the backend, what it answered with, what
      // the call cost, and how long it took.
      assert.deepStrictEqual(
        [
          first!.provider,
          first!.api,
          first!.model_id,
          first!.tokens_input,
          first!.tokens_output,
          first!.cost_total,
          first!.duration_ms,
          first!.provider_error_class,
        ],
        [
          "typesafe-jev",
          "systemone",
          "jev-1.14.0",
          "4120",
          "190",
          "0.000173",
          "240",
          "",
        ],
      );
      // A failed evaluation records no usage and no cost figure, and keeps the
      // classified error instead of a provider's own message.
      assert.deepStrictEqual(
        [
          second!.provider_error_class,
          second!.tokens_input,
          second!.tokens_output,
          second!.cost_total,
          second!.duration_ms,
        ],
        ["timeout", "", "", "", ""],
      );
      // `content` is the caller's JSON, stored whole: both records read back
      // byte for byte, so every key a producer wrote is still there after the
      // round trip - the completed evaluation's mode, question versions, state
      // digest and size, and its full answer set, and the failed one's error
      // class with no answers.
      assert.deepStrictEqual(first!.content, JSON.stringify(okContent));
      assert.deepStrictEqual(second!.content, JSON.stringify(errorContent));
      // The answers are what a reader calibrates thresholds against, so pin
      // them by value rather than only as part of the byte-for-byte text: the
      // completed evaluation reads back the full answer set it wrote, each
      // answer in its own shape, and the failed one holds no answer at all.
      const storedAnswers = JSON.parse(first!.content!).answers;
      assert.deepStrictEqual(Object.keys(storedAnswers), [
        "needs_frontier",
        "blast_radius",
      ]);
      assert.deepStrictEqual(storedAnswers, {
        needs_frontier: { type: "predicate", probability: 0.31 },
        blast_radius: {
          type: "score",
          score: 1.43,
          probabilities: { "0": 0.3, "1": 0.4, "2": 0.3 },
        },
      });
      assert.ok(!("answers" in JSON.parse(second!.content!)));
      // `resource` is written but outside `SESSION_EVENT_COLUMNS`, so
      // `bySession` returns no column for it, or for `action` or `authz_basis`,
      // for any event type. The port therefore cannot show what a row stored
      // there, so the stored value is pinned where it is durable - one direct
      // SELECT in `prototype/src/store/dolt-store.integration.test.ts`. What
      // this case pins is that the hook point travels in `content` and that
      // `resource` is a column the store will not accept a row without: it is
      // NOT NULL with no default, so a row that does not carry it is refused
      // rather than stored saying nothing about where the gate was asked.
      // `content` is not the same: the builder requires it and the column
      // stays nullable, so a caller that omits it gets a stored row.
      const missingResourceId = id("EV");
      const complete = decisionEvaluatedEvent({
        event_id: missingResourceId,
        session_id: "S1",
        trace_id: "trace",
        span_id: "span",
        principal_id: "dyfj-workbench",
        principal_type: "service",
        action: "evaluate",
        resource: "pre_turn",
        authz_basis: "decision:shadow",
        content: JSON.stringify(errorContent),
      });
      const { resource: _omitted, ...withoutResource } = complete;
      await assert.rejects(
        () => commitEvents(store, withoutResource as EventInsert),
      );
      assert.ok(!(await store.events.exists(missingResourceId)));
      assert.strictEqual(await store.events.countBySession("S1"), 2);
      // The type is one the store accepts, so its own enum check passes.
      assert.ok((EVENT_TYPE_VALUES as readonly string[]).includes(
        "decision_evaluated",
      ));
    },
  );

  run(
    "lineage reads each session's earliest session_start, unset columns as null",
    async (store) => {
      assert.deepStrictEqual(await store.events.lineage([]), new Map());
      // S1: a start written before the lineage columns existed, then a later
      // start that sets them. The earliest start is the record.
      await commitEvents(store, event({ session_id: "S1" }));
      await subject.tick();
      await commitEvents(
        store,
        event({
          session_id: "S1",
          parent_session_id: "LATER",
          lineage_depth: 2,
        }),
      );
      // S2: a dispatched child whose first start records every field; a
      // later start and a non-start event on S2 do not replace it.
      await commitEvents(
        store,
        event({
          session_id: "S2",
          parent_session_id: "S1",
          lineage_depth: 1,
          lineage_label: "lineage-fields",
          reasoning_effort: "high",
          turn_route: "acp",
          model_family: "gpt",
        }),
      );
      await subject.tick();
      await commitEvents(
        store,
        event({ session_id: "S2", parent_session_id: "OTHER" }),
        event({
          session_id: "S2",
          event_type: "model_selected",
          action: "select",
          parent_session_id: "NOT_A_START",
        }),
        // S3 has events but no session_start.
        event({
          session_id: "S3",
          event_type: "model_selected",
          action: "select",
          parent_session_id: "NOT_A_START",
        }),
      );
      const lineage = await store.events.lineage(["S1", "S2", "S3", "S4"]);
      assert.deepStrictEqual([...lineage.keys()].sort(), ["S1", "S2"]);
      assert.deepStrictEqual(lineage.get("S1"), {
        parentSessionId: null,
        depth: null,
        label: null,
        effort: null,
        route: null,
        family: null,
      });
      assert.deepStrictEqual(lineage.get("S2"), {
        parentSessionId: "S1",
        depth: 1,
        label: "lineage-fields",
        effort: "high",
        route: "acp",
        family: "gpt",
      });
    },
  );

  run(
    "latestRun names the session's newest completed model call or runner turn",
    async (store) => {
      assert.strictEqual(await store.events.latestRun("S1"), null);
      const call = (
        model: string | null,
        fields: Partial<EventInsert> = {},
      ) =>
        event({
          event_type: "provider_call",
          action: "invoke",
          resource: model ?? "none",
          model_id: model,
          provider_call_order: 1,
          provider_call_purpose: "initial",
          stop_reason: "stop",
          ...fields,
        });
      await commitEvents(store, call("first"));
      await subject.tick();
      await commitEvents(store, call("tool-step", { stop_reason: "tool_use" }));
      await subject.tick();
      // A call cut off at its output limit still ran on its model.
      await commitEvents(store, call("second", { stop_reason: "length" }));
      await subject.tick();
      // Newer events that do not show the session running on a model: a
      // selection, a failed or undispatched call, a compression call, a call
      // with no model, and another session's call.
      await commitEvents(
        store,
        event({
          event_type: "model_selected",
          action: "select",
          model_id: "selected-only",
        }),
        call("failed", { stop_reason: "error" }),
        call("undispatched", { stop_reason: "aborted" }),
        call("compressor", { provider_call_purpose: "context_compression" }),
        call(null),
        call("elsewhere", { session_id: "S2" }),
      );
      assert.deepStrictEqual(await store.events.latestRun("S1"), {
        kind: "model",
        slug: "second",
      });
      assert.deepStrictEqual(await store.events.latestRun("S2"), {
        kind: "model",
        slug: "elsewhere",
      });
      assert.strictEqual(await store.events.latestRun("S3"), null);
      // A turn's completed model response counts even without a matching
      // provider_call (whose write is best-effort); a cancelled one does not.
      await subject.tick();
      const response = (model: string, stop_reason: "stop" | "aborted") =>
        event({
          event_type: "model_response",
          action: "invoke",
          resource: model,
          model_id: model,
          stop_reason,
        });
      await commitEvents(store, response("responded", "stop"));
      await subject.tick();
      await commitEvents(store, response("cancelled", "aborted"));
      assert.deepStrictEqual(await store.events.latestRun("S1"), {
        kind: "model",
        slug: "responded",
      });
      // A later external-agent turn without a catalog model names its runner.
      await subject.tick();
      await commitEvents(
        store,
        event({
          event_type: "agent_response",
          action: "invoke",
          runner_kind: "external_agent",
          runner_profile: "fixture",
          stop_reason: "stop",
        }),
      );
      assert.deepStrictEqual(await store.events.latestRun("S1"), {
        kind: "runner",
        profile: "fixture",
      });
      // An empty-string model_id on agent_response also falls back to runner.
      await subject.tick();
      await commitEvents(
        store,
        event({
          event_type: "agent_response",
          action: "respond",
          model_id: "",
          runner_kind: "external_agent",
          runner_profile: "codex-chatgpt",
          stop_reason: "stop",
        }),
      );
      assert.deepStrictEqual(await store.events.latestRun("S1"), {
        kind: "runner",
        profile: "codex-chatgpt",
      });
      // A completed catalog-routed external-agent turn records model_id and restores as a model.
      await subject.tick();
      await commitEvents(
        store,
        event({
          event_type: "agent_response",
          action: "respond",
          model_id: "codex-chatgpt/gpt-6.2-sol",
          runner_kind: "external_agent",
          runner_profile: "codex-chatgpt",
          stop_reason: "stop",
        }),
      );
      assert.deepStrictEqual(await store.events.latestRun("S1"), {
        kind: "model",
        slug: "codex-chatgpt/gpt-6.2-sol",
      });
      // Cancelled or failed external-agent turns do not count, even with model_id set.
      await subject.tick();
      await commitEvents(
        store,
        event({
          event_type: "agent_response",
          action: "respond",
          model_id: "codex-chatgpt/aborted-model",
          runner_kind: "external_agent",
          runner_profile: "codex-chatgpt",
          stop_reason: "aborted",
        }),
        event({
          event_type: "agent_response",
          action: "respond",
          model_id: "codex-chatgpt/errored-model",
          runner_kind: "external_agent",
          runner_profile: "codex-chatgpt",
          stop_reason: "error",
        }),
      );
      assert.deepStrictEqual(await store.events.latestRun("S1"), {
        kind: "model",
        slug: "codex-chatgpt/gpt-6.2-sol",
      });
    },
  );

  run(
    "bySession orders, limits, filters by event and scopes to the session",
    async (store) => {
      const first = event();
      await commitEvents(store, first);
      await subject.tick();
      const second = event({ event_type: "model_response" });
      await commitEvents(store, second);
      await subject.tick();
      const third = event({ event_type: "session_end" });
      await commitEvents(store, third, event({ session_id: "S2" }));
      const ids = (rows: TextRow[]) => rows.map((r) => r.event_id);
      assert.deepStrictEqual(
        ids(
          await store.events.bySession({
            sessionId: "S1",
            limit: 10,
            order: "asc",
          }),
        ),
        [first.event_id, second.event_id, third.event_id],
      );
      assert.deepStrictEqual(
        ids(
          await store.events.bySession({
            sessionId: "S1",
            limit: 2,
            order: "desc",
          }),
        ),
        [third.event_id, second.event_id],
      );
      assert.deepStrictEqual(
        ids(
          await store.events.bySession({
            sessionId: "S1",
            eventId: String(second.event_id),
            limit: 10,
            order: "asc",
          }),
        ),
        [second.event_id],
      );
      assert.deepStrictEqual(
        await store.events.bySession({
          sessionId: "S2",
          eventId: String(second.event_id),
          limit: 10,
          order: "asc",
        }),
        [],
      );
    },
  );

  run(
    "events with the same explicit created_at order by event_id",
    async (store) => {
      const at = "2026-01-01 00:00:00.000000";
      const later = event({ event_id: "EV_TIE_B", created_at: at });
      const earlier = event({ event_id: "EV_TIE_A", created_at: at });
      // Written in the opposite order to their ids.
      await commitEvents(store, later);
      await commitEvents(store, earlier);
      const ids = async (order: "asc" | "desc") =>
        (await store.events.bySession({ sessionId: "S1", limit: 10, order }))
          .map((r) => r.event_id);
      assert.deepStrictEqual(await ids("asc"), ["EV_TIE_A", "EV_TIE_B"]);
      assert.deepStrictEqual(await ids("desc"), ["EV_TIE_B", "EV_TIE_A"]);
    },
  );

  run(
    "bySession rejects a malformed asOf and a non-positive limit",
    async (store) => {
      await assert.rejects(
        () =>
          store.events.bySession({
            sessionId: "S1",
            asOf: "yesterday'); DROP TABLE events; --",
            limit: 10,
            order: "asc",
          }),
        (error: unknown) =>
          error instanceof Error &&
          error.message.includes("asOf must be a timestamp"),
      );
      await assert.rejects(
        () =>
          store.events.bySession({ sessionId: "S1", limit: 0, order: "asc" }),
        (error: unknown) =>
          error instanceof Error &&
          error.message.includes("limit must be a positive integer"),
      );
    },
  );

  run("a batch is atomic: one invalid event writes nothing", async (store) => {
    const good = event();
    // Deliberately invalid: an event without its NOT NULL trace_id.
    const { trace_id: _omitted, ...bad } = event();
    await assert.rejects(() => commitEvents(store, good, bad as EventInsert));
    assert.ok(!(await store.events.exists(String(good.event_id))));
    assert.deepStrictEqual(await store.events.countBySession("S1"), 0);
  });

  run(
    "a batch is atomic: a failing mutation rolls back its events",
    async (store) => {
      await store.journal.commit({
        events: [],
        mutations: [sessionInsert("A")],
      });
      const e = event({ session_id: "B" });
      await assert.rejects(() =>
        store.journal.commit({
          events: [e],
          // Same slug as A: a unique-key violation.
          mutations: [sessionInsert("B", { slug: "slug-A" })],
        })
      );
      assert.ok(!(await store.events.exists(String(e.event_id))));
      assert.strictEqual(await store.sessions.summary("B"), null);
    },
  );

  run(
    "a failing projector leaves neither the event nor the projection changed",
    async (store) => {
      await store.journal.commit({
        events: [],
        mutations: [sessionInsert("S1")],
      });
      const before = await store.sessions.summary("S1");
      const e = event({ content: "never projected" });
      await assert.rejects(
        () => commitEvents(store, e),
        (error: unknown) =>
          error instanceof Error && error.message.includes("projector failed"),
      );
      assert.ok(!(await store.events.exists(String(e.event_id))));
      assert.deepStrictEqual(await store.sessions.summary("S1"), before);
    },
    { projectors: [failingProjector()] },
  );

  run(
    "projectors apply in the commit and create, then update, their row",
    async (store) => {
      await commitEvents(store, event({ content: "first" }));
      const created = await store.sessions.summary("S1");
      assert.deepStrictEqual(created?.slug, "projected-S1");
      assert.deepStrictEqual(created?.task_description, "first");
      await commitEvents(store, event({ content: "second" }));
      const detail = await store.sessions.detail({ sessionId: "S1" });
      assert.deepStrictEqual(detail?.task_description, "second");
      assert.deepStrictEqual(detail?.progress_done, "2");
      // An event the projector does not select leaves the table alone.
      await commitEvents(
        store,
        event({ session_id: "S9", event_type: "error" }),
      );
      assert.strictEqual(await store.sessions.summary("S9"), null);
    },
    { projectors: [sessionStartProjector()] },
  );

  test(
    `Store conformance (${subject.name}): projectors are deterministic: the same events give the same rows`,
    async () => {
      const events = [
        event({ session_id: "D1", content: "one" }),
        event({ session_id: "D2", content: "two" }),
        event({ session_id: "D1", content: "three" }),
      ];
      const project = async () => {
        const store = await subject.make({}, {
          projectors: [sessionStartProjector()],
        });
        try {
          for (const e of events) await commitEvents(store, e);
          return [
            withoutTimestamps(await store.sessions.detail({ sessionId: "D1" })),
            withoutTimestamps(await store.sessions.detail({ sessionId: "D2" })),
          ];
        } finally {
          await subject.dispose(store);
        }
      };
      const first = await project();
      assert.notDeepStrictEqual(first[0], null);
      assert.deepStrictEqual(await project(), first);
    },
  );

  run("the events table has no update or delete path", async (store) => {
    // The mutation surface is `journal.commit` and nothing else, and the event
    // reader only reads.
    assert.deepStrictEqual(
      Object.keys(store.journal).filter((k) => k !== "commit"),
      [],
    );
    assert.deepStrictEqual(
      Object.keys(store.events).sort(),
      ["bySession", "countBySession", "exists", "latestRun", "lineage"],
    );
    // Appending an existing event id is rejected, not an overwrite.
    const original = event({ content: "original" });
    await commitEvents(store, original);
    await assert.rejects(() =>
      commitEvents(store, { ...original, content: "rewritten" })
    );
    const rows = await store.events.bySession({
      sessionId: "S1",
      limit: 10,
      order: "asc",
    });
    assert.deepStrictEqual(rows.map((r) => r.content), ["original"]);
  });

  run(
    "an undeclared mutation kind is rejected and nothing is written",
    async (store) => {
      const e = event();
      await assert.rejects(
        () =>
          store.journal.commit({
            events: [e],
            mutations: [
              {
                kind: "session_delete",
                sessionId: "S1",
              } as unknown as UnjournaledMutation,
            ],
          }),
        UndeclaredMutationError,
      );
      assert.ok(!(await store.events.exists(String(e.event_id))));
    },
  );

  run(
    "an aborted commit rejects even when the batch is empty",
    async (store) => {
      const controller = new AbortController();
      controller.abort();
      const error = await captureRejection(() =>
        store.journal.commit({ events: [] }, { signal: controller.signal })
      );
      assert.deepStrictEqual((error as Error).name, "AbortError");
    },
  );

  run("an aborted commit writes nothing", async (store) => {
    const controller = new AbortController();
    controller.abort();
    const e = event();
    const error = await captureRejection(() =>
      store.journal.commit({ events: [e] }, { signal: controller.signal })
    );
    assert.deepStrictEqual((error as Error).name, "AbortError");
    assert.ok(!(await store.events.exists(String(e.event_id))));
  });

  // Each declared kind has a case below; a new kind fails here until it does.
  const exercised: Record<UnjournaledMutationKind, true> = {
    session_insert: true,
    session_update: true,
    memory_upsert: true,
  };
  test(
    `Store conformance (${subject.name}): every declared mutation kind is exercised`,
    () => {
      assert.deepStrictEqual(
        Object.keys(UNJOURNALED_MUTATION_KINDS).sort(),
        Object.keys(exercised).sort(),
      );
      for (const reason of Object.values(UNJOURNALED_MUTATION_KINDS)) {
        assert.ok(reason.length > 0);
      }
    },
  );

  // ─── sessions ──────────────────────────────────────────────────────────────

  run("session_insert and the session readers round-trip", async (store) => {
    await store.journal.commit({
      events: [],
      mutations: [
        sessionInsert("A", {
          sessionName: "Name A",
          workspace: "/work/a",
          content: "content A",
        }),
      ],
    });
    await subject.tick();
    await store.journal.commit({
      events: [],
      mutations: [
        sessionInsert("B", {
          status: "completed",
          progressDone: 2,
          progressTotal: 3,
        }),
      ],
    });
    assert.deepStrictEqual(await store.sessions.workspace("A"), {
      workspace: "/work/a",
    });
    assert.deepStrictEqual(await store.sessions.workspace("B"), {
      workspace: "",
    });
    assert.strictEqual(await store.sessions.workspace("missing"), null);
    const summary = await store.sessions.summary("A");
    assert.deepStrictEqual(withoutTimestamps(summary), {
      session_id: "A",
      slug: "slug-A",
      session_name: "Name A",
      task_description: "task A",
      project: "",
      status: "active",
    });
    assert.ok(!Number.isNaN(Date.parse(summary!.created_at!)));
    assert.strictEqual(await store.sessions.summary("missing"), null);
    assert.deepStrictEqual(
      (await store.sessions.list({ limit: 10 })).map((r) => r.session_id),
      ["B", "A"],
    );
    assert.deepStrictEqual(
      (await store.sessions.list({ limit: 1 })).map((r) => r.session_id),
      ["B"],
    );
    assert.deepStrictEqual(
      await store.sessions.list({ project: "elsewhere", limit: 10 }),
      [],
    );
    assert.deepStrictEqual(
      (await store.sessions.recent({ limit: 10 })).map((r) => r.session_id),
      ["B", "A"],
    );
    const completed = await store.sessions.recent({
      status: "completed",
      limit: 10,
    });
    assert.deepStrictEqual(
      completed.map((r) => [r.session_id, r.progress_done, r.progress_total]),
      [
        ["B", "2", "3"],
      ],
    );
    for (const limit of [0, -1, 1.5]) {
      await assert.rejects(
        () => store.sessions.list({ limit }),
        (error: unknown) =>
          error instanceof Error &&
          error.message.includes("limit must be a positive integer"),
      );
      await assert.rejects(
        () => store.sessions.recent({ limit }),
        (error: unknown) =>
          error instanceof Error &&
          error.message.includes("limit must be a positive integer"),
      );
    }
    const bySlug = await store.sessions.detail({ slug: "slug-A" });
    assert.deepStrictEqual(bySlug?.session_id, "A");
    assert.deepStrictEqual(bySlug?.mode, "interactive");
    assert.deepStrictEqual(bySlug?.effort_level, "");
    assert.deepStrictEqual(bySlug?.content, "content A");
    assert.strictEqual(
      await store.sessions.detail({ sessionId: "missing" }),
      null,
    );
  });

  run(
    "session_update sets status and progress, keeps content on null, and moves activity",
    async (store) => {
      await store.journal.commit({
        events: [],
        mutations: [
          sessionInsert("A", { content: "kept" }),
          sessionInsert("B"),
        ],
      });
      await subject.tick();
      await store.journal.commit({
        events: [],
        mutations: [{
          kind: "session_update",
          sessionId: "A",
          status: "completed",
          progressDone: 1,
          progressTotal: 1,
          content: null,
        }],
      });
      const a = await store.sessions.detail({ sessionId: "A" });
      assert.deepStrictEqual(
        [a?.status, a?.progress_done, a?.progress_total, a?.content],
        [
          "completed",
          "1",
          "1",
          "kept",
        ],
      );
      assert.deepStrictEqual(
        (await store.sessions.list({ limit: 10 })).map((r) => r.session_id),
        ["A", "B"],
      );
      await store.journal.commit({
        events: [],
        mutations: [{
          kind: "session_update",
          sessionId: "A",
          status: "completed",
          progressDone: 1,
          progressTotal: 1,
          content: "replaced",
        }],
      });
      assert.deepStrictEqual(
        (await store.sessions.detail({ sessionId: "A" }))?.content,
        "replaced",
      );
      // Updating a session that does not exist changes nothing.
      await store.journal.commit({
        events: [],
        mutations: [{
          kind: "session_update",
          sessionId: "missing",
          status: "active",
          progressDone: 0,
          progressTotal: 0,
          content: null,
        }],
      });
      assert.strictEqual(await store.sessions.summary("missing"), null);
    },
  );

  // ─── memories and clearance ────────────────────────────────────────────────

  const memorySeed = { memories: MEMORY_FIXTURE };
  const slugs = (rows: TextRow[]) => rows.map((r) => r.slug);

  run("loopback clearance reads every visibility class", async (store) => {
    const clearance = memoryClearanceFor("loopback");
    assert.deepStrictEqual(clearance, [...MEMORY_VISIBILITY_ALL]);
    // ORDER BY type follows the ENUM declaration (user, feedback, ..., project,
    // reference), not the alphabet.
    assert.deepStrictEqual(slugs(await store.memories.injected(clearance)), [
      "fixture_user_private",
      "fixture_project_public",
    ]);
    assert.deepStrictEqual(slugs(await store.memories.indexed(clearance)), [
      "fixture_feedback_shareable",
      "fixture_reference_client_safe",
    ]);
    const injected = await store.memories.injected(clearance);
    assert.deepStrictEqual(injected[0], {
      memory_id: "mem_private",
      slug: "fixture_user_private",
      type: "user",
      name: "Private User",
      description: "private row",
      content: "private content",
    });
    const indexed = await store.memories.indexed(clearance);
    assert.ok(!("content" in indexed[0]!));
    assert.deepStrictEqual(
      (await store.memories.bySlug("fixture_user_private", clearance))?.content,
      "private content",
    );
    assert.deepStrictEqual(slugs(await store.memories.list(clearance)), [
      "fixture_user_private",
      "fixture_user_public_never",
      "fixture_feedback_shareable",
      "fixture_project_public",
      "fixture_reference_client_safe",
    ]);
  }, { seed: memorySeed });

  run(
    "non-loopback clearance reads only client-safe and public rows",
    async (store) => {
      const clearance = memoryClearanceFor("remote");
      assert.deepStrictEqual(clearance, ["client_safe", "public"]);
      assert.deepStrictEqual(slugs(await store.memories.injected(clearance)), [
        "fixture_project_public",
      ]);
      assert.deepStrictEqual(slugs(await store.memories.indexed(clearance)), [
        "fixture_reference_client_safe",
      ]);
      assert.strictEqual(
        await store.memories.bySlug("fixture_user_private", clearance),
        null,
      );
      assert.strictEqual(
        await store.memories.bySlug("fixture_feedback_shareable", clearance),
        null,
      );
    },
    { seed: memorySeed },
  );

  run(
    "MCP stdio clearance lists and reads only client-safe and public rows",
    async (store) => {
      const clearance = MCP_STDIO_MEMORY_CLEARANCE;
      assert.deepStrictEqual([...clearance], ["client_safe", "public"]);
      assert.deepStrictEqual(slugs(await store.memories.list(clearance)), [
        "fixture_user_public_never",
        "fixture_project_public",
        "fixture_reference_client_safe",
      ]);
      assert.deepStrictEqual(
        slugs(await store.memories.list(clearance, { type: "project" })),
        ["fixture_project_public"],
      );
      assert.deepStrictEqual(
        await store.memories.list(clearance, { type: "feedback" }),
        [],
      );
      assert.deepStrictEqual(
        (await store.memories.bySlug("fixture_project_public", clearance))
          ?.content,
        "public content",
      );
      assert.strictEqual(
        await store.memories.bySlug("fixture_user_private", clearance),
        null,
      );
      assert.strictEqual(
        await store.memories.bySlug("' OR '1'='1", clearance),
        null,
      );
    },
    { seed: memorySeed },
  );

  run("an empty clearance reads nothing", async (store) => {
    assert.deepStrictEqual(await store.memories.injected([]), []);
    assert.deepStrictEqual(await store.memories.indexed([]), []);
    assert.deepStrictEqual(await store.memories.list([]), []);
    assert.strictEqual(
      await store.memories.bySlug("fixture_project_public", []),
      null,
    );
  }, { seed: memorySeed });

  run(
    "memory_upsert inserts a private index row, then replaces only its text",
    async (store) => {
      const upsert = (fields: Record<string, string>): UnjournaledMutation => ({
        kind: "memory_upsert",
        memoryId: id("MEM"),
        slug: "written",
        type: "project",
        name: "Written",
        description: "first",
        content: "first content",
        ...fields,
      } as UnjournaledMutation);
      await store.journal.commit({ events: [], mutations: [upsert({})] });
      const remote = memoryClearanceFor("remote");
      const all = memoryClearanceFor("loopback");
      assert.strictEqual(await store.memories.bySlug("written", remote), null);
      assert.deepStrictEqual(slugs(await store.memories.indexed(all)), [
        "written",
      ]);
      const first = await store.memories.bySlug("written", all);
      await store.journal.commit({
        events: [],
        mutations: [upsert({
          type: "reference",
          name: "Renamed",
          description: "second",
          content: "second content",
        })],
      });
      const second = await store.memories.bySlug("written", all);
      assert.deepStrictEqual(second, {
        memory_id: first!.memory_id,
        slug: "written",
        type: "project",
        name: "Renamed",
        description: "second",
        content: "second content",
      });
    },
  );

  // ─── reference data and spend ──────────────────────────────────────────────

  run(
    "models.listActive returns active rows by tier then slug",
    async (store) => {
      const rows = await store.models.listActive();
      assert.deepStrictEqual(rows.map((r) => r.slug), [
        "alpha-local",
        "zeta-local",
        "hosted",
      ]);
      assert.deepStrictEqual(rows[1], {
        slug: "zeta-local",
        display_name: "Zeta Local",
        provider: "ollama",
        api: "openai-completions",
        base_url: "http://localhost:11434/v1",
        tier: "0",
        cost_input: "0.000000",
        cost_output: "0.000000",
        cost_cache_read: "0.000000",
        cost_cache_write: "0.000000",
        capabilities: "text,code",
        context_window: "32768",
        max_output_tokens: "4096",
        architecture: "moe",
        total_params_b: "36.00",
        active_params_b: "3.00",
        recommended_quant: "Q4_K_M",
        resident_ram_gib: "24.00",
        reasoning_effort_control: "0",
      });
      assert.deepStrictEqual(
        [
          rows[2]!.cost_output,
          rows[2]!.cost_cache_read,
          rows[2]!.cost_cache_write,
          rows[2]!.base_url,
          rows[2]!.reasoning_effort_control,
        ],
        ["15.500000", "0.300000", "3.750000", "", "1"],
      );
    },
    { seed: { models: MODEL_FIXTURE } },
  );

  run(
    "models.listInactiveSlugs returns only inactive slugs, sorted",
    async (store) => {
      assert.deepStrictEqual(await store.models.listInactiveSlugs(), [
        "retired",
      ]);
    },
    { seed: { models: MODEL_FIXTURE } },
  );

  run("prompts.active reads an active prompt by slug", async (store) => {
    assert.deepStrictEqual(await store.prompts.active("companion-base"), {
      content: "active prompt",
    });
    assert.strictEqual(await store.prompts.active("retired-prompt"), null);
    assert.strictEqual(await store.prompts.active("missing"), null);
  }, { seed: { prompts: PROMPT_FIXTURE } });

  run(
    "spend baselines sum provider_call costs by session and day",
    async (store) => {
      const cost = (
        sessionId: string,
        cost_total: number | null,
        event_type: EventType = "provider_call",
      ) => event({ session_id: sessionId, event_type, cost_total });
      await commitEvents(
        store,
        // A completed two-call turn: its model_response repeats the calls'
        // total and its budget_summary repeats it again; neither counts.
        cost("S1", 0.5),
        // A call OpenRouter billed (BIT-698's provider_billed basis) counts
        // like an estimated one: the baseline sums cost_total.
        event({
          session_id: "S1",
          event_type: "provider_call",
          cost_total: 0.25,
          cost_basis: "provider_billed",
        }),
        cost("S1", 0.75, "model_response"),
        cost("S1", 0.75, "budget_summary"),
        // A halted turn: paid calls, a budget_summary, no model_response.
        cost("S1", 1, "provider_call"),
        cost("S1", 1, "budget_summary"),
        cost("S2", 1.125),
        cost("S2", 1.125, "model_response"),
        cost("S3", 2),
        cost("S1", 0),
        cost("S1", null),
      );
      // Every write is after a day that started in the past.
      assert.deepStrictEqual(
        await store.spend.baselines("S1", "2000-01-01 00:00:00"),
        {
          sessionSpentUsd: 1.75,
          sessionSpentTodayUsd: 1.75,
          dailyOtherSessionsUsd: 3.125,
        },
      );
      // A day that starts in the future has no spend yet.
      assert.deepStrictEqual(
        await store.spend.baselines("S1", "2999-01-01 00:00:00"),
        {
          sessionSpentUsd: 1.75,
          sessionSpentTodayUsd: 0,
          dailyOtherSessionsUsd: 0,
        },
      );
      assert.deepStrictEqual(
        await store.spend.baselines("none", "2000-01-01 00:00:00"),
        {
          sessionSpentUsd: 0,
          sessionSpentTodayUsd: 0,
          dailyOtherSessionsUsd: 4.875,
        },
      );
    },
  );
}
