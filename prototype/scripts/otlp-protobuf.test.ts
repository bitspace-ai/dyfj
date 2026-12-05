import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { encodeExportTraceServiceRequest } from "./otlp-protobuf.ts";
import type {
  OtlpAnyValue,
  OtlpExportTraceServiceRequest,
  OtlpKeyValue,
} from "./otlp-mapper.ts";

function attr(name: string, value: OtlpAnyValue): OtlpKeyValue {
  return { key: name, value };
}

interface WireField {
  field: number;
  wireType: number;
  varint?: bigint;
  fixed64?: Uint8Array;
  fixed32?: Uint8Array;
  bytes?: Uint8Array;
}

/** Minimal protobuf wire decoder for unit verification. */
function decodeWire(buf: Uint8Array): WireField[] {
  const fields: WireField[] = [];
  let i = 0;
  const readVarint = (): bigint => {
    let result = 0n;
    let shift = 0n;
    while (i < buf.length) {
      const b = buf[i++];
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result;
      shift += 7n;
    }
    throw new Error("truncated varint");
  };
  while (i < buf.length) {
    const tag = readVarint();
    const field = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (wireType === 0) {
      fields.push({ field, wireType, varint: readVarint() });
    } else if (wireType === 1) {
      fields.push({ field, wireType, fixed64: buf.subarray(i, i + 8) });
      i += 8;
    } else if (wireType === 2) {
      const len = Number(readVarint());
      fields.push({ field, wireType, bytes: buf.subarray(i, i + len) });
      i += len;
    } else if (wireType === 5) {
      fields.push({ field, wireType, fixed32: buf.subarray(i, i + 4) });
      i += 4;
    } else {
      throw new Error(`unexpected wireType ${wireType}`);
    }
  }
  return fields;
}

describe("encodeExportTraceServiceRequest", () => {
  it("encodes OTLP ExportTraceServiceRequest with valid proto3 field numbers and wire types", () => {
    const req: OtlpExportTraceServiceRequest = {
      resourceSpans: [{
        resource: {
          attributes: [
            attr("service.name", { stringValue: "dyfj-workbench" }),
          ],
        },
        scopeSpans: [{
          scope: { name: "dyfj.otlp-exporter", version: "0.1.0" },
          spans: [{
            traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
            spanId: "00f067aa0ba902b7",
            parentSpanId: "11f067aa0ba902b1",
            traceState: "rojo=00f067aa0ba902b7",
            flags: 1,
            name: "chat deepseek",
            kind: 3,
            startTimeUnixNano: "1796482800000000000",
            endTimeUnixNano: "1796482801500000000",
            attributes: [
              attr("gen_ai.operation.name", { stringValue: "chat" }),
              attr("gen_ai.usage.input_tokens", { intValue: "1200" }),
              attr("dyfj.cost_total", { doubleValue: 0.00125 }),
              attr("dyfj.tool.is_error", { boolValue: true }),
              attr("gen_ai.response.finish_reasons", {
                arrayValue: { values: [{ stringValue: "stop" }] },
              }),
            ],
            events: [{
              timeUnixNano: "1796482800500000000",
              name: "model_selected",
              attributes: [attr("model", { stringValue: "deepseek" })],
            }],
            links: [{
              traceId: "11223344556677889900aabbccddeeff",
              spanId: "2233445566778899",
              attributes: [
                attr("dyfj.link.type", { stringValue: "dispatch" }),
              ],
            }],
            status: { code: 2, message: "rate_limited" },
          }],
        }],
      }],
    };

    const bytes = encodeExportTraceServiceRequest(req);
    assert.ok(bytes.byteLength > 0);

    const top = decodeWire(bytes);
    assert.equal(top.length, 1);
    assert.equal(top[0].field, 1); // resource_spans

    const rs = decodeWire(top[0].bytes!);
    const resourceField = rs.find((f) => f.field === 1)!;
    const scopeSpansField = rs.find((f) => f.field === 2)!;
    assert.ok(resourceField?.bytes);
    assert.ok(scopeSpansField?.bytes);

    const ss = decodeWire(scopeSpansField.bytes);
    const scopeField = ss.find((f) => f.field === 1)!;
    const spanField = ss.find((f) => f.field === 2)!;
    assert.ok(scopeField?.bytes);
    assert.ok(spanField?.bytes);

    const span = decodeWire(spanField.bytes);
    const byNum = (n: number) => span.find((f) => f.field === n);

    assert.equal(
      Buffer.from(byNum(1)!.bytes!).toString("hex"),
      "4bf92f3577b34da6a3ce929d0e0e4736",
    );
    assert.equal(
      Buffer.from(byNum(2)!.bytes!).toString("hex"),
      "00f067aa0ba902b7",
    );
    assert.equal(
      Buffer.from(byNum(3)!.bytes!).toString("utf8"),
      "rojo=00f067aa0ba902b7",
    );
    assert.equal(
      Buffer.from(byNum(4)!.bytes!).toString("hex"),
      "11f067aa0ba902b1",
    );
    assert.equal(
      Buffer.from(byNum(5)!.bytes!).toString("utf8"),
      "chat deepseek",
    );
    assert.equal(byNum(6)!.varint, 3n);

    const startView = new DataView(
      byNum(7)!.fixed64!.buffer,
      byNum(7)!.fixed64!.byteOffset,
      8,
    );
    assert.equal(startView.getBigUint64(0, true), 1796482800000000000n);

    const endView = new DataView(
      byNum(8)!.fixed64!.buffer,
      byNum(8)!.fixed64!.byteOffset,
      8,
    );
    assert.equal(endView.getBigUint64(0, true), 1796482801500000000n);

    // 5 attributes (field 9), 1 event (field 11), 1 link (field 13), status (field 15), flags (field 16)
    assert.equal(span.filter((f) => f.field === 9).length, 5);
    assert.equal(span.filter((f) => f.field === 11).length, 1);
    assert.equal(span.filter((f) => f.field === 13).length, 1);

    const status = decodeWire(byNum(15)!.bytes!);
    assert.equal(
      Buffer.from(status.find((f) => f.field === 2)!.bytes!).toString("utf8"),
      "rate_limited",
    );
    assert.equal(status.find((f) => f.field === 3)!.varint, 2n);

    const flagsView = new DataView(
      byNum(16)!.fixed32!.buffer,
      byNum(16)!.fixed32!.byteOffset,
      4,
    );
    assert.equal(flagsView.getUint32(0, true), 1);
  });
});
