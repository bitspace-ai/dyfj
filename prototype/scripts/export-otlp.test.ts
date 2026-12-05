import assert from "node:assert/strict";
import { mkdtemp, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  DEFAULT_OTLP_ENDPOINT,
  parseExportOtlpArgs,
  parseSinceValue,
  queryEventsForExport,
  writePrivateExportFile,
} from "./export-otlp.ts";
import type { DoltSelect } from "../src/store/mod.ts";

describe("parseSinceValue", () => {
  const now = new Date("2026-12-05T15:00:00.000Z");

  it("parses relative durations (m, h, d) and strict ISO-8601 timestamps", () => {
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
    assert.equal(
      parseSinceValue("2026-12-01", now).toISOString(),
      "2026-12-01T00:00:00.000Z",
    );
  });

  it("rejects bare numbers, timezone-less datetimes, and invalid calendar dates", () => {
    assert.throws(() => parseSinceValue("0h", now));
    assert.throws(() => parseSinceValue("5", now));
    assert.throws(() => parseSinceValue("2026-12-05T10:00:00", now));
    assert.throws(() => parseSinceValue("2026-02-30", now));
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
    assert.equal(opts.format, "protobuf");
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
        "traces.otlp.json",
        "--env",
        "staging",
        "--node",
        "cluster-node-1",
        "--no-include-children",
        "--include-content",
      ],
      now,
    );
    assert.equal(opts.since?.toISOString(), "2026-12-05T10:00:00.000Z");
    assert.equal(opts.until?.toISOString(), "2026-12-05T14:00:00.000Z");
    assert.equal(opts.outPath, "traces.otlp.json");
    assert.equal(opts.environment, "staging");
    assert.equal(opts.node, "cluster-node-1");
    assert.equal(opts.includeChildren, false);
    assert.equal(opts.includeContent, true);
  });

  it("rejects missing selectors, unknown flags, inverted time windows, and out-of-range bounds", () => {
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
    assert.throws(
      () => parseExportOtlpArgs(["--since", "1h", "--batch-size", "99999"], now),
      /batch-size/i,
    );
    assert.throws(
      () => parseExportOtlpArgs(["--since", "1h", "--format", "xml"], now),
      /format/i,
    );
    assert.throws(
      () =>
        parseExportOtlpArgs(
          ["--since", "1h", "--timeout-ms", "3000000000"],
          now,
        ),
      /timeout-ms/i,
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

    const result = await queryEventsForExport(reader, {
      sessions: ["S_PARENT"],
      includeChildren: true,
      includeContent: false,
      limit: 500,
    });

    assert.equal(result.rowsTruncated, false);
    assert.equal(result.childDiscoveryTruncated, false);
    const mainQuery = calls[calls.length - 1];
    assert.ok(mainQuery.sql.includes("UNIX_TIMESTAMP(created_at)"));
    assert.ok(mainQuery.sql.includes("LIMIT 501"));
    assert.equal(mainQuery.sql.includes("tool_arguments"), false);
    assert.equal(mainQuery.sql.includes("tool_result"), false);
    assert.equal(mainQuery.sql.includes("runner_workspace"), false);
    assert.equal(mainQuery.sql.includes(", content"), false);
    assert.equal(/\bthinking\b/.test(mainQuery.sql), false);
    assert.ok(mainQuery.params.includes("S_PARENT"));
    assert.ok(mainQuery.params.includes("S_CHILD"));
  });

  it("caps content/tool columns in SQL with LEFT() and reports LIMIT truncation explicitly", async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const reader: DoltSelect = {
      async select(sql, params = []) {
        calls.push({ sql, params });
        return [
          { event_id: "E1", session_id: "S1", event_type: "session_start", created_at: "1796482800.000000", trace_id: "a".repeat(32), span_id: "1".repeat(16) },
          { event_id: "E2", session_id: "S1", event_type: "session_end", created_at: "1796482801.000000", trace_id: "a".repeat(32), span_id: "2".repeat(16) },
          { event_id: "E3", session_id: "S1", event_type: "session_end", created_at: "1796482802.000000", trace_id: "a".repeat(32), span_id: "3".repeat(16) },
        ];
      },
    };

    const result = await queryEventsForExport(reader, {
      sessions: ["S1"],
      includeChildren: false,
      includeContent: true,
      limit: 2,
    });

    assert.equal(calls.length, 1);
    assert.ok(calls[0].sql.includes("LEFT(content, 16385) AS content"));
    assert.ok(calls[0].sql.includes("LEFT(thinking, 16385) AS thinking"));
    assert.ok(calls[0].sql.includes("LEFT(CAST(tool_arguments AS CHAR), 16385)"));
    assert.ok(calls[0].sql.includes("LEFT(tool_result, 16385) AS tool_result"));
    assert.equal(calls[0].sql.includes("runner_workspace"), false);
    assert.equal(result.rowsTruncated, true);
    assert.equal(result.rows.length, 2);
  });
});

describe("writePrivateExportFile", () => {
  it("writes with mode 0600 and refuses to write through a symlink", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dyfj-otlp-file-"));
    try {
      const target = join(dir, "out.json");
      await writePrivateExportFile(target, "{}\n");
      const info = await stat(target);
      assert.equal(info.mode & 0o777, 0o600);

      const link = join(dir, "link.json");
      await symlink(target, link);
      await assert.rejects(
        () => writePrivateExportFile(link, '{"evil":true}\n'),
        (err: unknown) =>
          err instanceof Error &&
          "code" in err &&
          (err as NodeJS.ErrnoException).code === "ELOOP",
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
