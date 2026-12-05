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
        assertOtlpEndpoint("http://otel.talos.internal:4318/v1/traces", {
          includeContent: false,
        }),
      /https/i,
    );
    assert.doesNotThrow(() =>
      assertOtlpEndpoint("https://otel.talos.internal/v1/traces", {
        includeContent: false,
      })
    );
    assert.throws(
      () =>
        assertOtlpEndpoint("https://otel.talos.internal/v1/traces", {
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
  it("POSTs OTLP JSON batches to a loopback collector and reports non-2xx errors", async () => {
    const received: { contentType: string | undefined; body: unknown }[] = [];
    let failNext = false;

    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      if (failNext) {
        res.writeHead(503, { "content-type": "text/plain" });
        res.end("collector overloaded");
        return;
      }
      received.push({
        contentType: req.headers["content-type"],
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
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
      const result = await postOtlpTraces(endpoint, [sample, sample], {
        includeContent: false,
        timeoutMs: 5_000,
      });
      assert.equal(result.batchesSent, 2);
      assert.equal(received.length, 2);
      assert.equal(received[0].contentType, "application/json");

      failNext = true;
      await assert.rejects(
        () =>
          postOtlpTraces(endpoint, [sample], {
            includeContent: false,
            timeoutMs: 5_000,
          }),
        /HTTP 503/,
      );
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});
