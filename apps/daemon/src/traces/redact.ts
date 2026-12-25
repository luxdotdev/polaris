import {
  redactCommand,
  redactNamed,
  redactText,
  redactUrls,
  sensitive,
} from "@polaris/client/redact";
import type { TraceAttributes } from "@polaris/protocol";
import type { Schema } from "effect";
import type { OtlpAttribute, OtlpValue } from "./otlp.ts";

export { redactCommand, redactNamed, redactText, redactUrls, sensitive };

const bareArg = /^[A-Za-z0-9_\-./:=,@%+]+$/;

// In double quotes when it holds a single one: `'\''` splits the word that a value is read in.
const quoteArg = (arg: string): string => {
  if (bareArg.test(arg)) return arg;

  return arg.includes("'") ? `"${arg.replace(/["\\$`]/g, "\\$&")}"` : `'${arg}'`;
};

/**
 * An argv as a command line that a shell reads back as the same arguments, so a value ends with its own.
 * Past `limit` characters the arguments left are only counted: one cut inside its quotes would not read back.
 * `whole` is false when some were.
 */
export const cutArgv = (argv: ReadonlyArray<string>, limit: number) => {
  const words: string[] = [];
  let length = 0;

  for (const word of argv.map(quoteArg)) {
    length += word.length + 1;

    if (length > limit) {
      const counted = `… (${argv.length - words.length} more arguments)`;

      return { text: [...words, counted].join(" "), whole: false };
    }

    words.push(word);
  }

  return { text: words.join(" "), whole: true };
};

export const joinArgv = (argv: ReadonlyArray<string>, limit = Number.POSITIVE_INFINITY): string =>
  cutArgv(argv, limit).text;

// `TOKEN=a`, `--env=TOKEN=a` and `X-Api-Key: a`.
const namedArg = /^(?:--?[A-Za-z][\w-]*=)?([A-Za-z_][\w.-]*)(?:=|:[ \t]*(?!\/\/))(?=[^])/;

// An Approval shows what follows a line break in a value, as it may run. What is stored hides it all.
const withoutNamed = (arg: string): string => {
  const [named, name] = namedArg.exec(arg) ?? [];

  return name !== undefined && sensitive(name) ? `${named}[redacted]` : arg;
};

/** An argv as one redacted command line; a flag and its value sit in different elements. */
export const redactArgv = (argv: ReadonlyArray<string>): string =>
  redactCommand(joinArgv(argv.map(withoutNamed)));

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
    const joined = joinArgv(argv);
    // It may be no argv: what either reading hides stays hidden.
    const redacted = redactText(redactArgv(argv));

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

// Attributes that hold a part of a URL; `url.query` has no `?`, which is what makes `code=` a credential.
const urlPart = /(?:^|\.)(?:url\.(query|path|fragment)|http\.(?:target|route))$/;

const partMarks = new Map([
  ["query", "?"],
  ["fragment", "#"],
]);

// The URL rules need a scheme and a host; what they leave is read as text too, past a blank or a quote.
const redactUrlPart = (part: string, text: string): string => {
  const mark = partMarks.get(part) ?? "/";
  const lead = text.startsWith(mark) ? "" : mark;
  const base = "https://x";
  const safe = redactText(redactText(`${base}${lead}${text}`).slice(base.length));

  return safe.slice(lead.length);
};

const keyedValue = (key: string, value: OtlpValue | undefined): Schema.Json => {
  const plain = value === undefined ? undefined : scalarText(value);

  // Judged with its key, as `pin: 1234` is in text (V-529).
  const named = plain === undefined ? undefined : redactNamed(key, plain);

  if (named !== undefined) return named;
  const text = value?.stringValue;

  if (text !== undefined && statementKey.test(key)) {
    return redactText(text.replace(redisAuth, "$1[redacted]"));
  }

  const part = urlPart.exec(key);

  return text === undefined || part === null
    ? attributeValue(value)
    : redactUrlPart(part[1] ?? "path", text);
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
