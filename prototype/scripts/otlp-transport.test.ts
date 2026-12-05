import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { loopbackBindSkip } from "../testing/loopback-bind.ts";
import {
  assertOtlpEndpoint,
  isLoopbackHostname,
  postOtlpTraces,
} from "./otlp-transport.ts";
import type { OtlpExportTraceServiceRequest } from "./otlp-mapper.ts";

describe("isLoopbackHostname / assertOtlpEndpoint", () => {
  it("accepts canonical loopback hosts over plain http with or without content", () => {
    for (const host of ["localhost", "127.0.0.1", "127.0.0.42", "[::1]"]) {
      assert.equal(isLoopbackHostname(host), true);
      const url = `http://${host}:6006/v1/traces`;
      assert.doesNotThrow(() => assertOtlpEndpoint(url, { includeContent: false }));
      assert.doesNotThrow(() => assertOtlpEndpoint(url, { includeContent: true }));
    }
  });

  it("rejects spoofed loopback hostnames like 127.attacker.example", () => {
    assert.equal(isLoopbackHostname("127.attacker.example"), false);
    assert.throws(
      () =>
        assertOtlpEndpoint("http://127.attacker.example:6006/v1/traces", {
          includeContent: false,
        }),
      /https/i,
    );
  });

  it("requires https for non-loopback endpoints and refuses includeContent off-loopback", () => {
    assert.throws(
      () =>
        assertOtlpEndpoint("http://otel.example.internal:4318/v1/traces", {
          includeContent: false,
        }),
      /https/i,
    );
    assert.doesNotThrow(() =>
      assertOtlpEndpoint("https://otel.example.internal/v1/traces", {
        includeContent: false,
      })
    );
    assert.throws(
      () =>
        assertOtlpEndpoint("https://otel.example.internal/v1/traces", {
          includeContent: true,
        }),
      /loopback/i,
    );
  });

  it("rejects embedded URL credentials and non-http schemes", () => {
    const withCreds = ["https://user", "pass@collector.example.com/v1/traces"]
      .join(":");
    assert.throws(
      () =>
        assertOtlpEndpoint(withCreds, {
          includeContent: false,
        }),
      /credentials/i,
    );
    assert.throws(
      () =>
        assertOtlpEndpoint("file:///tmp/traces.json", {
          includeContent: false,
        }),
      /http/i,
    );
  });
});

describe("postOtlpTraces", { skip: await loopbackBindSkip() }, () => {
  it("POSTs OTLP protobuf by default and JSON when requested, refuses redirects, enforces timeout bounds, and reports partial delivery on failure", async () => {
    const received: { contentType: string | undefined; raw: Buffer }[] = [];
    let mode: "ok" | "redirect" | "fail-second" = "ok";
    let requestCount = 0;

    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      requestCount += 1;
      if (mode === "redirect") {
        res.writeHead(307, { location: "http://other.example/v1/traces" });
        res.end("redirecting");
        return;
      }
      if (mode === "fail-second" && requestCount === 2) {
        res.writeHead(503, { "content-type": "text/plain" });
        res.end("collector \x1b[31moverloaded\x1b[0m");
        return;
      }
      received.push({
        contentType: req.headers["content-type"],
        raw: Buffer.concat(chunks),
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const endpoint = `http://127.0.0.1:${port}/v1/traces`;

    const sample: OtlpExportTraceServiceRequest = {
      resourceSpans: [{
        resource: { attributes: [] },
        scopeSpans: [{ scope: { name: "dyfj", version: "1" }, spans: [] }],
      }],
    };

    try {
      await assert.rejects(
        () =>
          postOtlpTraces(endpoint, [sample], {
            includeContent: false,
            timeoutMs: 3_000_000_000,
          }),
        /timeoutMs/,
      );

      const protoResult = await postOtlpTraces(endpoint, [sample, sample], {
        includeContent: false,
        timeoutMs: 5_000,
      });
      assert.equal(protoResult.batchesSent, 2);
      assert.equal(received.length, 2);
      assert.equal(received[0].contentType, "application/x-protobuf");
      assert.ok(received[0].raw.byteLength > 0);

      const jsonResult = await postOtlpTraces(endpoint, [sample], {
        format: "json",
        includeContent: false,
        timeoutMs: 5_000,
      });
      assert.equal(jsonResult.batchesSent, 1);
      assert.equal(received[2].contentType, "application/json");
      assert.deepEqual(JSON.parse(received[2].raw.toString("utf8")), sample);

      mode = "redirect";
      await assert.rejects(
        () =>
          postOtlpTraces(endpoint, [sample], {
            includeContent: true,
            timeoutMs: 5_000,
          }),
        /refused redirect \(HTTP 307\)/,
      );

      mode = "fail-second";
      requestCount = 0;
      await assert.rejects(
        () =>
          postOtlpTraces(endpoint, [sample, sample], {
            includeContent: false,
            timeoutMs: 5_000,
          }),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, /HTTP 503 after delivering 1\/2 batch\(es\)/);
          assert.equal(err.message.includes("\x1b"), false);
          assert.ok(err.message.includes("\\x1b[31moverloaded\\x1b[0m"));
          return true;
        },
      );
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});
