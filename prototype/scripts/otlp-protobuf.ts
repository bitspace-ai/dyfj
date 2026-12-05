/**
 * Zero-dependency proto3 binary encoder for OTLP/HTTP
 * `opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest`
 * (`application/x-protobuf`, required by OTLP/HTTP servers such as Arize
 * Phoenix, which rejects JSON with HTTP 415).
 *
 * Field numbers match `opentelemetry-proto` v1:
 * - `ExportTraceServiceRequest`: 1=resource_spans
 * - `ResourceSpans`: 1=resource, 2=scope_spans
 * - `Resource`: 1=attributes
 * - `ScopeSpans`: 1=scope, 2=spans
 * - `InstrumentationScope`: 1=name, 2=version
 * - `Span`: 1=trace_id, 2=span_id, 3=trace_state, 4=parent_span_id, 5=name,
 *   6=kind, 7=start_time_unix_nano, 8=end_time_unix_nano, 9=attributes,
 *   11=events, 13=links, 15=status, 16=flags
 * - `Span.Event`: 1=time_unix_nano, 2=name, 3=attributes
 * - `Span.Link`: 1=trace_id, 2=span_id, 3=trace_state, 4=attributes
 * - `Status`: 2=message, 3=code
 * - `KeyValue`: 1=key, 2=value
 * - `AnyValue`: 1=string_value, 2=bool_value, 3=int_value, 4=double_value,
 *   5=array_value (`ArrayValue`: 1=values)
 */

import type {
  OtlpAnyValue,
  OtlpExportTraceServiceRequest,
  OtlpKeyValue,
  OtlpSpan,
  OtlpSpanEvent,
  OtlpSpanLink,
} from "./otlp-mapper.ts";

class ProtoWriter {
  readonly #parts: Uint8Array[] = [];

  #varint(value: bigint): void {
    let v = BigInt.asUintN(64, value);
    const bytes: number[] = [];
    while (v >= 0x80n) {
      bytes.push(Number((v & 0x7fn) | 0x80n));
      v >>= 7n;
    }
    bytes.push(Number(v));
    this.#parts.push(Uint8Array.from(bytes));
  }

  #tag(field: number, wireType: 0 | 1 | 2 | 5): void {
    this.#varint(BigInt((field << 3) | wireType));
  }

  varintField(field: number, value: number | bigint): void {
    const v = typeof value === "bigint" ? value : BigInt(value);
    if (v === 0n) return;
    this.#tag(field, 0);
    this.#varint(v);
  }

  boolField(field: number, value: boolean): void {
    // Always write explicit bool_value inside AnyValue oneof (even false).
    this.#tag(field, 0);
    this.#varint(value ? 1n : 0n);
  }

  int64OneofField(field: number, value: bigint): void {
    this.#tag(field, 0);
    this.#varint(value);
  }

  fixed64Field(field: number, value: bigint): void {
    if (value === 0n) return;
    this.#tag(field, 1);
    const buf = new Uint8Array(8);
    new DataView(buf.buffer).setBigUint64(0, BigInt.asUintN(64, value), true);
    this.#parts.push(buf);
  }

  doubleOneofField(field: number, value: number): void {
    this.#tag(field, 1);
    const buf = new Uint8Array(8);
    new DataView(buf.buffer).setFloat64(0, value, true);
    this.#parts.push(buf);
  }

  fixed32Field(field: number, value: number): void {
    if (value === 0) return;
    this.#tag(field, 5);
    const buf = new Uint8Array(4);
    new DataView(buf.buffer).setUint32(0, value >>> 0, true);
    this.#parts.push(buf);
  }

  bytesField(field: number, bytes: Uint8Array, omitEmpty = true): void {
    if (omitEmpty && bytes.byteLength === 0) return;
    this.#tag(field, 2);
    this.#varint(BigInt(bytes.byteLength));
    this.#parts.push(bytes);
  }

  stringField(field: number, value: string | undefined, omitEmpty = true): void {
    if (value === undefined) return;
    if (omitEmpty && value.length === 0) return;
    this.bytesField(field, Buffer.from(value, "utf8"), omitEmpty);
  }

  hexBytesField(field: number, hex: string | undefined): void {
    if (hex === undefined || hex.length === 0) return;
    this.bytesField(field, Buffer.from(hex, "hex"));
  }

  finish(): Uint8Array {
    let total = 0;
    for (const part of this.#parts) total += part.byteLength;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of this.#parts) {
      out.set(part, offset);
      offset += part.byteLength;
    }
    return out;
  }
}

function encodeAnyValue(val: OtlpAnyValue): Uint8Array {
  const w = new ProtoWriter();
  if ("stringValue" in val) {
    w.stringField(1, val.stringValue, false);
  } else if ("boolValue" in val) {
    w.boolField(2, val.boolValue);
  } else if ("intValue" in val) {
    w.int64OneofField(3, BigInt(val.intValue));
  } else if ("doubleValue" in val) {
    w.doubleOneofField(4, val.doubleValue);
  } else if ("arrayValue" in val) {
    const arr = new ProtoWriter();
    for (const item of val.arrayValue.values) {
      arr.bytesField(1, encodeAnyValue(item), false);
    }
    w.bytesField(5, arr.finish(), false);
  }
  return w.finish();
}

function encodeKeyValue(kv: OtlpKeyValue): Uint8Array {
  const w = new ProtoWriter();
  w.stringField(1, kv.key);
  w.bytesField(2, encodeAnyValue(kv.value), false);
  return w.finish();
}

function encodeEvent(event: OtlpSpanEvent): Uint8Array {
  const w = new ProtoWriter();
  w.fixed64Field(1, BigInt(event.timeUnixNano));
  w.stringField(2, event.name);
  for (const attr of event.attributes ?? []) {
    w.bytesField(3, encodeKeyValue(attr));
  }
  return w.finish();
}

function encodeLink(link: OtlpSpanLink): Uint8Array {
  const w = new ProtoWriter();
  w.hexBytesField(1, link.traceId);
  w.hexBytesField(2, link.spanId);
  w.stringField(3, link.traceState);
  for (const attr of link.attributes ?? []) {
    w.bytesField(4, encodeKeyValue(attr));
  }
  return w.finish();
}

function encodeSpan(span: OtlpSpan): Uint8Array {
  const w = new ProtoWriter();
  w.hexBytesField(1, span.traceId);
  w.hexBytesField(2, span.spanId);
  w.stringField(3, span.traceState);
  w.hexBytesField(4, span.parentSpanId);
  w.stringField(5, span.name);
  w.varintField(6, span.kind);
  w.fixed64Field(7, BigInt(span.startTimeUnixNano));
  w.fixed64Field(8, BigInt(span.endTimeUnixNano));
  for (const attr of span.attributes) {
    w.bytesField(9, encodeKeyValue(attr));
  }
  for (const event of span.events ?? []) {
    w.bytesField(11, encodeEvent(event));
  }
  for (const link of span.links ?? []) {
    w.bytesField(13, encodeLink(link));
  }
  if (span.status !== undefined) {
    const sw = new ProtoWriter();
    sw.stringField(2, span.status.message);
    sw.varintField(3, span.status.code);
    w.bytesField(15, sw.finish());
  }
  if (span.flags !== undefined) {
    w.fixed32Field(16, span.flags);
  }
  return w.finish();
}

/** Encode an OTLP `ExportTraceServiceRequest` into proto3 wire bytes. */
export function encodeExportTraceServiceRequest(
  request: OtlpExportTraceServiceRequest,
): Uint8Array {
  const root = new ProtoWriter();
  for (const rs of request.resourceSpans) {
    const rsw = new ProtoWriter();
    const rw = new ProtoWriter();
    for (const attr of rs.resource.attributes) {
      rw.bytesField(1, encodeKeyValue(attr));
    }
    rsw.bytesField(1, rw.finish());
    for (const ss of rs.scopeSpans) {
      const ssw = new ProtoWriter();
      const scw = new ProtoWriter();
      scw.stringField(1, ss.scope.name);
      scw.stringField(2, ss.scope.version);
      ssw.bytesField(1, scw.finish());
      for (const span of ss.spans) {
        ssw.bytesField(2, encodeSpan(span));
      }
      rsw.bytesField(2, ssw.finish());
    }
    root.bytesField(1, rsw.finish());
  }
  return root.finish();
}
