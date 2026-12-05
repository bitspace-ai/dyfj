import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_OTLP_ENDPOINT,
  parseExportOtlpArgs,
  parseSinceValue,
  queryEventsForExport,
} from "./export-otlp.ts";
import type { DoltSelect } from "../src/store/mod.ts";

describe("parseSinceValue", () => {
  const now = new Date("2026-12-05T15:00:00.000Z");

  it("parses relative durations (m, h, d) and ISO timestamps", () => {
    assert.equal(
      parseSinceValue("30m", now).toISOString(),
      "2026-12-05T14:30:00.000Z",
    );
    assert.equal(
      parseSinceValue("24h", now).toISOString(),
      "2026-12-04T15:00:00.000Z",
    );
    assert.equal(
      parseSinceValue("7d", now).toISOString(),
      "2026-11-28T15:00:00.000Z",
    );
    assert.equal(
      parseSinceValue("2026-12-01T00:00:00Z", now).toISOString(),
      "2026-12-01T00:00:00.000Z",
    );
  });

  it("rejects malformed values", () => {
    assert.throws(() => parseSinceValue("0h", now));
    assert.throws(() => parseSinceValue("yesterday", now));
    assert.throws(() => parseSinceValue("", now));
  });
});

describe("parseExportOtlpArgs", () => {
  const now = new Date("2026-12-05T15:00:00.000Z");

  it("parses session selectors with safe defaults", () => {
    const opts = parseExportOtlpArgs(["--session", "S1", "--session", "S2"], now);
    assert.deepEqual(opts.sessions, ["S1", "S2"]);
    assert.equal(opts.includeChildren, true);
    assert.equal(opts.includeContent, false);
    assert.equal(opts.endpoint, DEFAULT_OTLP_ENDPOINT);
    assert.equal(opts.serviceName, "dyfj-workbench");
    assert.equal(opts.environment, "local");
    assert.equal(opts.dryRun, false);
  });

  it("parses --since, --until, --out, --node, and --no-include-children", () => {
    const opts = parseExportOtlpArgs(
      [
        "--since",
        "2026-12-05T10:00:00Z",
        "--until",
        "2026-12-05T14:00:00Z",
        "--out",
        "/tmp/out.json",
        "--env",
        "talos",
        "--node",
        "cluster-node-1",
        "--no-include-children",
        "--include-content",
      ],
      now,
    );
    assert.equal(opts.since?.toISOString(), "2026-12-05T10:00:00.000Z");
    assert.equal(opts.until?.toISOString(), "2026-12-05T14:00:00.000Z");
    assert.equal(opts.outPath, "/tmp/out.json");
    assert.equal(opts.environment, "talos");
    assert.equal(opts.node, "cluster-node-1");
    assert.equal(opts.includeChildren, false);
    assert.equal(opts.includeContent, true);
  });

  it("rejects missing selectors, unknown flags, inverted time windows, and invalid bounds", () => {
    assert.throws(() => parseExportOtlpArgs([], now), /--session|--since/);
    assert.throws(() => parseExportOtlpArgs(["--bogus"], now), /unknown/i);
    assert.throws(
      () =>
        parseExportOtlpArgs(
          ["--since", "2026-12-05T14:00:00Z", "--until", "2026-12-05T10:00:00Z"],
          now,
        ),
      /until/i,
    );
    assert.throws(
      () => parseExportOtlpArgs(["--since", "1h", "--batch-size", "0"], now),
      /batch-size/i,
    );
  });
});

describe("queryEventsForExport", () => {
  it("omits content/tool payload columns in SQL when includeContent is false and discovers child sessions", async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const reader: DoltSelect = {
      async select(sql, params = []) {
        calls.push({ sql, params });
        if (sql.includes("parent_session_id IN")) {
          return [{ session_id: "S_CHILD" }];
        }
        if (sql.includes("event_type = 'dispatch_started'")) {
          return [];
        }
        return [];
      },
    };

    await queryEventsForExport(reader, {
      sessions: ["S_PARENT"],
      includeChildren: true,
      includeContent: false,
      limit: 500,
    });

    const mainQuery = calls[calls.length - 1];
    assert.ok(mainQuery.sql.includes("UNIX_TIMESTAMP(created_at)"));
    assert.equal(mainQuery.sql.includes("tool_arguments"), false);
    assert.equal(mainQuery.sql.includes("tool_result"), false);
    assert.equal(mainQuery.sql.includes("runner_workspace"), false);
    assert.equal(mainQuery.sql.includes(", content"), false);
    assert.ok(mainQuery.params.includes("S_PARENT"));
    assert.ok(mainQuery.params.includes("S_CHILD"));
  });

  it("includes tool_arguments, tool_result, and content when includeContent is true", async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const reader: DoltSelect = {
      async select(sql, params = []) {
        calls.push({ sql, params });
        return [];
      },
    };

    await queryEventsForExport(reader, {
      sessions: ["S1"],
      includeChildren: false,
      includeContent: true,
      limit: 100,
    });

    assert.equal(calls.length, 1);
    assert.ok(calls[0].sql.includes("CAST(tool_arguments AS CHAR)"));
    assert.ok(calls[0].sql.includes("tool_result"));
    assert.ok(calls[0].sql.includes("content"));
    assert.equal(calls[0].sql.includes("runner_workspace"), false);
  });
});
