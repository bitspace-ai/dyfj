/**
 * Argument validation against a command's declared input schema, and the
 * model-visible reason an invalid call is denied with. Validation runs before
 * the policy verdict and before the executor, so an invalid call never runs.
 */

import type { JsonSchemaObject, JsonSchemaProperty } from "./definition.ts";
import { MAX_CANONICAL_JSON_DEPTH } from "../kernel/canonical-json.ts";

/**
 * Render the argument shape a command expects, from its input schema: a
 * one-line JSON-ish shape (`{"path": string (required)}`) followed by one
 * description line per documented property. Deterministic and value-free, so
 * it is safe for both model context and the durable event log.
 */
function describeExpectedArguments(schema: JsonSchemaObject): string {
  const properties = Object.entries(schema.properties ?? {});
  if (properties.length === 0) return "{} (no arguments)";
  const required = new Set(schema.required ?? []);
  const shape = properties
    .map(([name, property]) => {
      const typeName = property.anyOf !== undefined
        ? property.anyOf.map((branch) => branch.type ?? "value").join(" | ")
        : (property.type ?? "value");
      return `"${name}": ${typeName} (${
        [required.has(name) ? "required" : "optional", describeBounds(property)]
          .filter((part) => part !== "").join(", ")
      })`;
    })
    .join(", ");
  const descriptions = properties
    .filter(([, property]) => property.description)
    .map(([name, property]) => `  ${name} — ${property.description}`);
  return [`{${shape}}`, ...descriptions].join("\n");
}

/** The declared numeric range, as `1 to 600`, `at least 1` or `at most 600`. */
function describeBounds(property: JsonSchemaProperty): string {
  const { minimum, maximum } = property;
  if (minimum !== undefined && maximum !== undefined) {
    return `${minimum} to ${maximum}`;
  }
  if (minimum !== undefined) return `at least ${minimum}`;
  if (maximum !== undefined) return `at most ${maximum}`;
  return "";
}

/**
 * The model-visible reason for an invalid-arguments denial. The bare
 * validation verdict ("missing required argument: path") gives the model
 * nothing to correct with — observed in the field as a verbatim retry of the
 * same malformed call, which the loop's repeat guard then turns into a forced
 * conclusion. Wrap the verdict with the tool name, the expected argument
 * shape, a summary of what was received, and an explicit corrected-retry
 * instruction.
 *
 * The received summary names only keys DECLARED in the tool's schema and
 * reports any others as a bare count. Both argument values AND unrecognized
 * property names are untrusted model output that can carry a path, token, or
 * personal text, and this string is persisted to the durable event log and
 * replayed to the provider — so nothing model-controlled is echoed verbatim
 * (CWE-532); only the tool's own schema vocabulary appears.
 */
export function formatInvalidArgumentsReason(
  commandId: string,
  schema: JsonSchemaObject,
  args: Record<string, unknown>,
  validationError: string,
): string {
  const declared = schema.properties ?? {};
  const received = Object.keys(args);
  // Own-property test, not `in`: `in` walks the prototype chain, so a
  // model-sent key like `constructor` or `__proto__` would otherwise count as
  // a declared property and be echoed verbatim.
  const recognized = received.filter((key) => Object.hasOwn(declared, key));
  const unrecognized = received.length - recognized.length;
  let receivedText: string;
  if (received.length === 0) {
    receivedText = "(none)";
  } else {
    const parts = recognized.map((key) => `"${key}"`);
    if (unrecognized > 0) {
      parts.push(`${unrecognized} not declared in the schema`);
    }
    receivedText = parts.join(", ");
  }
  return [
    `invalid arguments for ${commandId}: ${validationError}`,
    `expected: ${describeExpectedArguments(schema)}`,
    `received keys: ${receivedText}`,
    `The call was rejected before execution. Call ${commandId} again with ` +
    `arguments matching the expected shape.`,
  ].join("\n");
}

/**
 * Whether any value in a call's arguments is not plain data: holds an
 * accessor (a getter, or a setter without one) where a JSON walk would read a
 * value, or is a value `canonicalJson` refuses outright (a `BigInt`, a
 * throwing `toJSON`). The check reads each value's own property descriptors
 * and recurses only through `descriptor.value`, never through the value
 * itself, so walking it runs no accessor and calls no `toJSON` hook it has
 * not already been told is absent.
 *
 * The validator, the planner's grant selection, the digest and a durable
 * failure reason all read the call's argument values, so the first accessor
 * read happens there, before recording - and a throwing accessor has already
 * ended the call by then. This is the second half of that story: the decision
 * record asks before it reads. A call whose arguments are plain data is
 * digested and scoped by value; a call whose arguments are not is recorded
 * with the contract's no-digest and empty-scope forms rather than walked into
 * an accessor at all. Plain-data arguments answer `false` without running any
 * accessor, so the ordinary call is unaffected.
 */
export function hasAccessorArgumentValue(
  args: Record<string, unknown>,
): boolean {
  return valueHasAccessor(args, 0);
}

function valueHasAccessor(value: unknown, depth: number): boolean {
  if (depth > MAX_CANONICAL_JSON_DEPTH) return true;
  if (typeof value === "object" && value !== null) {
    // A value canonicalJson refuses before serialization is not digestible.
    if (
      typeof (value as { toJSON?: unknown }).toJSON === "function" ||
      typeof value === "bigint"
    ) return true;
  }
  if (Array.isArray(value)) {
    // Indexed by descriptor, never by element read: `value[index]` would run
    // an element accessor the check exists to detect.
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, index);
      if (descriptor === undefined || "get" in descriptor) return true;
      if (valueHasAccessor(descriptor.value, depth + 1)) return true;
    }
    return false;
  }
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (descriptor === undefined || "get" in descriptor) return true;
    if (valueHasAccessor(descriptor.value, depth + 1)) return true;
  }
  return false;
}

export function validateCommandArguments(
  schema: JsonSchemaObject,
  args: Record<string, unknown>,
): string | null {
  const properties = schema.properties ?? {};
  const required = schema.required ?? [];

  // Membership on the model-controlled `args` and against `properties` uses an
  // own-property test, never `in`: `in` walks the prototype chain, so a key
  // like `constructor`, `toString`, or `__proto__` would spuriously satisfy
  // `additionalProperties: false` (bypassing validation) or read as declared.
  for (const field of required) {
    if (!Object.hasOwn(args, field)) {
      return `missing required argument: ${field}`;
    }
  }

  if (schema.additionalProperties === false) {
    for (const field of Object.keys(args)) {
      // Do not echo the raw name: a property name is untrusted model output and
      // could itself carry a path, token, or personal text, and this string is
      // persisted to the durable event log and replayed to the provider.
      if (!Object.hasOwn(properties, field)) {
        return "unexpected argument not declared in the tool's schema";
      }
    }
  }

  for (const [field, property] of Object.entries(properties)) {
    if (!Object.hasOwn(args, field)) continue;
    const error = validateCommandArgumentValue(property, args[field], field);
    if (error !== null) return error;
  }

  return null;
}

function validateCommandArgumentValue(
  property: JsonSchemaProperty,
  value: unknown,
  field: string,
): string | null {
  // `null` is a legal value for a property the upstream schema marked
  // nullable, and the sibling constraints describe the non-null form, so they
  // are not applied to it. An `enum` is the exception: it states the exact
  // admitted values, so a nullable enum that omits null still refuses null.
  if (value === null && property.nullable === true) {
    if (property.enum !== undefined && !property.enum.includes(null)) {
      return `${field} must be one of the declared values`;
    }
    return null;
  }
  // A value must match one `anyOf` branch and every sibling constraint.
  if (
    property.anyOf !== undefined &&
    property.anyOf.length > 0 &&
    !property.anyOf.some((branch) =>
      validateCommandArgumentValue(branch, value, field) === null
    )
  ) {
    return `${field} does not match any allowed shape`;
  }
  const actualType = Array.isArray(value)
    ? "array"
    : value === null
    ? "null"
    : typeof value;
  if (property.type === "integer") {
    if (actualType !== "number" || !Number.isInteger(value)) {
      return `${field} must be an integer`;
    }
  } else if (property.type !== undefined && actualType !== property.type) {
    return `${field} must be a ${property.type}`;
  }
  if (
    property.enum !== undefined &&
    !property.enum.some((candidate) => Object.is(candidate, value))
  ) {
    return `${field} must be one of the declared values`;
  }
  if (property.type === "integer" || property.type === "number") {
    // The bounds are the schema's own, so naming them tells the model the
    // accepted range without echoing the value it sent.
    if (
      property.minimum !== undefined && (value as number) < property.minimum
    ) {
      return `${field} must be at least ${property.minimum}`;
    }
    if (
      property.maximum !== undefined && (value as number) > property.maximum
    ) {
      return `${field} must be at most ${property.maximum}`;
    }
  }
  if (
    property.type === "string" &&
    property.pattern &&
    !new RegExp(property.pattern).test(String(value))
  ) {
    return `${field} does not match required pattern`;
  }
  if (
    property.type === "array" && property.maxItems !== undefined &&
    (value as unknown[]).length > property.maxItems
  ) {
    return `${field} exceeds the declared item limit`;
  }
  if (property.type === "array" && property.items !== undefined) {
    for (let index = 0; index < (value as unknown[]).length; index++) {
      const error = validateCommandArgumentValue(
        property.items,
        (value as unknown[])[index],
        `${field}[${index}]`,
      );
      if (error !== null) return error;
    }
  }
  if (property.type === "object") {
    const object = value as Record<string, unknown>;
    const properties = property.properties ?? {};
    for (const required of property.required ?? []) {
      if (!Object.hasOwn(object, required)) {
        return `${field}.${required} is required`;
      }
    }
    if (property.additionalProperties === false) {
      for (const key of Object.keys(object)) {
        if (!Object.hasOwn(properties, key)) {
          return `${field} has an unexpected property`;
        }
      }
    }
    for (const [key, child] of Object.entries(properties)) {
      if (!Object.hasOwn(object, key)) continue;
      const error = validateCommandArgumentValue(
        child,
        object[key],
        `${field}.${key}`,
      );
      if (error !== null) return error;
    }
  }
  return null;
}
