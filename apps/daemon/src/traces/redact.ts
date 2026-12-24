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

// `headerName` and `Header.Name` as `header_name`.
const keyWords = (key: string): string =>
  key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[.-]/g, "_")
    .toLowerCase();

const nameKey = /^(.*_)?(?:name|key|header|headername|field|param|parameter|variable|env)$/;

const valueKey = /^(.*_)?(?:value|val)$/;

const shortNameKey = /^(.*_)?k$/;

const shortValueKey = /^(.*_)?v$/;

// The prefixes under which `names` holds a credential's name: `header_` for `header.name`.
const secretPrefixes = (
  items: ReadonlyArray<OtlpAttribute>,
  names: RegExp
): ReadonlySet<string> => {
  const prefixes = items.flatMap(({ key, value }) => {
    const match = value?.stringValue === undefined ? null : names.exec(keyWords(key));

    return match !== null && sensitive(value?.stringValue ?? "") ? [match[1] ?? ""] : [];
  });

  return new Set(prefixes);
};

/** `{header.name: "x-api-key", header.value: "x"}`, `{k: "password", v: "x"}`: the name hides its value. */
const namedSecrets = (items: ReadonlyArray<OtlpAttribute>): ((key: string) => boolean) => {
  const long = secretPrefixes(items, nameKey);
  const short = secretPrefixes(items, shortNameKey);

  if (long.size === 0 && short.size === 0) return () => false;

  const names = (key: string, pattern: RegExp, prefixes: ReadonlySet<string>) => {
    const match = pattern.exec(keyWords(key));

    return match !== null && prefixes.has(match[1] ?? "");
  };

  return (key) => names(key, valueKey, long) || names(key, shortValueKey, short);
};

// `url.query` holds a query without its `?`, which is what makes `code=` a credential.
const keyedValue = (key: string, value: OtlpValue | undefined): Schema.Json => {
  const text = value?.stringValue;

  if (text !== undefined && statementKey.test(key)) {
    return redactText(text.replace(redisAuth, "$1[redacted]"));
  }

  if (text === undefined || !/(?:^|\.)url\.query$/.test(key)) return attributeValue(value);

  return text.startsWith("?") ? redactText(text) : redactText(`?${text}`).slice(1);
};

// Redis takes a password after `AUTH`; in prose the word means anything, in a statement only this.
const redisAuth = /^((?:HELLO[^\S\r\n]+\d[^\S\r\n]+)?AUTH[^\S\r\n]+)\S.*$/gim;

const statementKey = /(?:^|\.)(?:db\.statement|db\.query\.text)$/;

export const attributes = (items: ReadonlyArray<OtlpAttribute> = []): TraceAttributes => {
  const named = namedSecrets(items);

  return Object.fromEntries(
    items.map(({ key, value }) => [
      key,
      sensitive(key) || named(key) ? "[redacted]" : keyedValue(key, value),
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
