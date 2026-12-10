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

const stringArray = (value: OtlpValue | undefined): ReadonlyArray<string> | undefined => {
  const values = value?.arrayValue?.values ?? [];

  const strings = values.flatMap((part) =>
    part.stringValue === undefined ? [] : [part.stringValue]
  );

  return strings.length > 0 && strings.length === values.length ? strings : undefined;
};

// An argv-like string array is redacted as one line; it is stored joined when that hides a value.
const arrayValue = (value: OtlpValue): Schema.Json => {
  const argv = stringArray(value);

  if (argv !== undefined) {
    const joined = argv.map(quoteArg).join(" ");
    const redacted = redactText(joined);

    if (redacted !== joined) return redacted;
  }

  return (value.arrayValue?.values ?? []).map(attributeValue);
};

export const attributes = (items: ReadonlyArray<OtlpAttribute> = []): TraceAttributes =>
  Object.fromEntries(
    items.map(({ key, value }) => [key, sensitive(key) ? "[redacted]" : attributeValue(value)])
  );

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
