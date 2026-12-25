/** Values under credential keys in a JSON document, masked whatever their type (ENG-1446). */
import { replaceJsonStrings } from "@polaris/protocol";
import { Array as Arrays, Option, Predicate, Schema } from "effect";

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

const isRecord = (value: Schema.Json): value is { readonly [key: string]: Schema.Json } =>
  Predicate.isObject(value) && !Arrays.isArray(value);

const holdsKey = (value: Schema.Json, isKey: (key: string) => boolean): boolean => {
  if (Arrays.isArray<Schema.Json>(value)) return value.some((item) => holdsKey(item, isKey));

  if (!isRecord(value)) return false;

  return Object.entries(value).some(([key, child]) => isKey(key) || holdsKey(child, isKey));
};

const masked = (value: Schema.Json, isKey: (key: string) => boolean): Schema.Json => {
  if (Arrays.isArray<Schema.Json>(value)) return value.map((item) => masked(item, isKey));

  if (!isRecord(value)) return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      isKey(key) ? "[redacted]" : masked(child, isKey),
    ])
  );
};

const COLON = /\s*:/y;

const parseString = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));

const ESCAPE = /\\(?:u([0-9a-f]{4})|(.))/gis;

/** A key as JSON reads it, `\u0070assword` included; one with a bad escape is decoded by hand. */
const decodedKey = (quoted: string) =>
  Option.getOrElse(parseString(quoted), () =>
    quoted
      .slice(1, -1)
      .replace(ESCAPE, (_, code: string | undefined, char: string | undefined) =>
        code === undefined ? (char ?? "") : String.fromCharCode(Number.parseInt(code, 16))
      )
  );

/** Whether a `"key"` before a colon is a credential's, for text that isn't valid JSON too. */
const keyed = (text: string, isKey: (key: string) => boolean) => {
  let found = false;

  replaceJsonStrings(text, (quoted, end) => {
    COLON.lastIndex = end;

    if (found || !COLON.test(text)) return undefined;
    found = isKey(decodedKey(quoted));

    return { text: quoted, end };
  });

  return found;
};

/**
 * `text` with every value under a key `isKey` accepts replaced by `"[redacted]"`. Text with such a
 * key is re-serialized, so an earlier duplicate key's value can't survive; invalid JSON holding
 * one is replaced whole.
 */
export const maskJsonCredentials = (text: string, isKey: (key: string) => boolean): string =>
  Option.match(parseJson(text), {
    onNone: () => (keyed(text, isKey) ? JSON.stringify("[redacted]") : text),
    // Duplicate keys collapse on parse, so the raw text is checked for a credential key too.
    onSome: (parsed) =>
      holdsKey(parsed, isKey) || keyed(text, isKey) ? JSON.stringify(masked(parsed, isKey)) : text,
  });
