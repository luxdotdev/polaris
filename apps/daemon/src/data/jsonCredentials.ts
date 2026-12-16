/** Values under credential keys in a JSON document, masked whatever their type (ENG-1446). */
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

/** A key with a string or bare value, for text that isn't valid JSON. */
const KEYED = /"((?:\\.|[^"\\])*)"\s*:/g;

/**
 * `text` with every value under a key `isKey` accepts replaced by `"[redacted]"`. Text with such a
 * key is re-serialized, so an earlier duplicate key's value can't survive; invalid JSON holding
 * one is replaced whole.
 */
export const maskJsonCredentials = (text: string, isKey: (key: string) => boolean): string =>
  Option.match(parseJson(text), {
    onNone: () =>
      [...text.matchAll(KEYED)].some((match) => isKey(match[1]!))
        ? JSON.stringify("[redacted]")
        : text,
    // Duplicate keys collapse on parse, so the raw text is checked for a credential key too.
    onSome: (parsed) =>
      holdsKey(parsed, isKey) || [...text.matchAll(KEYED)].some((match) => isKey(match[1]!))
        ? JSON.stringify(masked(parsed, isKey))
        : text,
  });
