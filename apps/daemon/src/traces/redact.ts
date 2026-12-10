import { redactText, redactUrls, sensitive } from "@polaris/client/redact";
import type { TraceAttributes } from "@polaris/protocol";
import type { Schema } from "effect";
import type { OtlpAttribute, OtlpValue } from "./otlp.ts";

export { redactText, redactUrls, sensitive };

// Quote words with spaces or quotes, so `["--password", "my secret"]` reads as one value.
const quoteArg = (arg: string): string =>
  arg === "" || /[\s"'\\]/.test(arg) ? JSON.stringify(arg) : arg;

/** An argv as one redacted command line; a flag and its value sit in different elements. */
export const redactArgv = (argv: ReadonlyArray<string>): string =>
  redactText(argv.map(quoteArg).join(" "));

const scalarText = (part: OtlpValue): string | undefined => {
  if (part.stringValue !== undefined) return part.stringValue;

  if (part.intValue !== undefined) return String(part.intValue);

  if (part.doubleValue !== undefined) return String(part.doubleValue);

  return part.boolValue === undefined ? undefined : String(part.boolValue);
};

// Every element as text, when all are scalars: `["--password", 5, "hunter2"]` is still an argv.
const scalarArray = (value: OtlpValue | undefined): ReadonlyArray<string> | undefined => {
  const values = value?.arrayValue?.values ?? [];

  const texts = values.flatMap((part) => {
    const text = scalarText(part);

    return text === undefined ? [] : [text];
  });

  return texts.length > 0 && texts.length === values.length ? texts : undefined;
};

// An element after a sensitive name is its value: `["x-api-key", "abc", "accept", "json"]`.
const pairValues = (value: OtlpValue): Schema.Json | undefined => {
  const values = value.arrayValue?.values ?? [];

  const hidden = values.map((_, index) => {
    const name = values[index - 1]?.stringValue;

    return name !== undefined && sensitive(name);
  });

  return hidden.includes(true)
    ? values.map((part, index) => (hidden[index] === true ? "[redacted]" : attributeValue(part)))
    : undefined;
};

// An argv-like array is redacted as one line; it is stored joined when that hides a value.
const arrayValue = (value: OtlpValue): Schema.Json => {
  const argv = scalarArray(value);

  if (argv !== undefined) {
    const joined = argv.map(quoteArg).join(" ");
    const redacted = redactText(joined);

    if (redacted !== joined) return redacted;
  }

  return pairValues(value) ?? (value.arrayValue?.values ?? []).map(attributeValue);
};

const nameKey = /^(?:name|key|header|headername|field|param|parameter|variable|env)$/i;

// `{name: "DB_PASSWORD", value: "x"}`: a sensitive name hides its sibling `value`.
const namesSecret = (items: ReadonlyArray<OtlpAttribute>): boolean =>
  items.some(
    ({ key, value }) =>
      nameKey.test(key) && value?.stringValue !== undefined && sensitive(value.stringValue)
  );

export const attributes = (items: ReadonlyArray<OtlpAttribute> = []): TraceAttributes => {
  const pairSecret = namesSecret(items);

  return Object.fromEntries(
    items.map(({ key, value }) => [
      key,
      sensitive(key) || (pairSecret && /^value$/i.test(key)) ? "[redacted]" : attributeValue(value),
    ])
  );
};

export const attributeValue = (value: OtlpValue | undefined): Schema.Json => {
  if (value === undefined) return null;

  if (value.stringValue !== undefined) return redactText(value.stringValue);

  if (value.boolValue !== undefined) return value.boolValue;

  if (value.intValue !== undefined) return String(value.intValue);

  if (value.doubleValue !== undefined) return value.doubleValue;
  // Binary telemetry has no safe text interpretation; never persist opaque credential containers.

  if (value.bytesValue !== undefined) return "[redacted]";

  if (value.arrayValue !== undefined) return arrayValue(value);

  return attributes(value.kvlistValue?.values);
};
