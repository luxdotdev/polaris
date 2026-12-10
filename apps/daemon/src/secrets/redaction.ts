import { Predicate } from "effect";

/**
 * Replacing live secrets with a marker: in text, longest secret first in one pass, and in JSON
 * data by walking its strings, so JSON escapes and schema literals are never rewritten.
 */

/** What stands in for a live secret in anything Polaris records. */
export const REDACTED = "[secret]";

export type Json = null | boolean | number | string | ReadonlyArray<Json> | JsonObject;

export interface JsonObject {
  readonly [key: string]: Json;
}

type Path = ReadonlyArray<string | number>;

/** What replaces a whole string whose schema rejects the marker inside it. */
const FALLBACKS: ReadonlyArray<string> = [REDACTED, "redacted", ""];

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Passes until the text stops changing; a secret overlapping the marker could otherwise reappear. */
const MAX_PASSES = 4;

/** A text redactor for `secrets`, or null when there are none. */
export const textRedactor = (secrets: ReadonlyArray<string>): ((text: string) => string) | null => {
  if (secrets.length === 0) return null;

  const longestFirst = [...new Set(secrets)].sort((a, b) => b.length - a.length);
  // The marker comes first so a secret inside an earlier marker is left alone.
  const pattern = new RegExp([REDACTED, ...longestFirst].map(escapeRegExp).join("|"), "g");
  const once = (text: string) => text.replace(pattern, REDACTED);

  return (text) => {
    let current = text;

    for (let pass = 0; pass < MAX_PASSES; pass++) {
      const next = once(current);

      if (next === current) return current;
      current = next;
    }

    return current;
  };
};

const isObject = (value: Json): value is JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);

const isArray = (value: Json): value is ReadonlyArray<Json> => Array.isArray(value);

/** `value` with `text` applied to every string and object key, deeply. */
export const redactDeep = (value: Json, text: (s: string) => string): Json => {
  if (Predicate.isString(value)) return text(value);

  if (isArray(value)) return value.map((child) => redactDeep(child, text));

  if (!isObject(value)) return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [text(key), redactDeep(child, text)])
  );
};

/** `root` with the node at `path` replaced by `change(node)`. */
const updateAt = (root: Json, path: Path, change: (node: Json) => Json): Json => {
  if (path.length === 0) return change(root);

  const [head, ...rest] = path;

  if (isArray(root))
    return root.map((child, index) => (index === head ? updateAt(child, rest, change) : child));

  if (!isObject(root) || !Predicate.isString(head) || !(head in root)) return root;

  return { ...root, [head]: updateAt(root[head]!, rest, change) };
};

const renameKey = (node: Json, from: string, to: string): Json =>
  isObject(node)
    ? Object.fromEntries(Object.entries(node).map(([k, v]) => [k === from ? to : k, v]))
    : node;

/**
 * `value` with every secret redacted that `valid` still accepts. Where redacting a whole node
 * breaks `valid` (a schema literal or tag holds the secret), its children are tried one by one.
 */
export const redactValid = (
  value: Json,
  text: (s: string) => string,
  valid: (candidate: Json) => boolean
): Json => {
  let current = value;

  const accept = (candidate: Json) => {
    if (!valid(candidate)) return false;

    current = candidate;

    return true;
  };

  const visitKeys = (node: JsonObject, path: Path) => {
    for (const key of Object.keys(node)) {
      const renamed = text(key);

      if (renamed !== key) accept(updateAt(current, path, (at) => renameKey(at, key, renamed)));
    }
  };

  const visit = (node: Json, path: Path): void => {
    const redacted = redactDeep(node, text);

    if (JSON.stringify(redacted) === JSON.stringify(node)) return;

    if (accept(updateAt(current, path, () => redacted))) return;

    // Fail closed: a string that rejects the marker is replaced whole, unless only its own value fits.
    if (Predicate.isString(node)) {
      FALLBACKS.some((fallback) => accept(updateAt(current, path, () => fallback)));

      return;
    }

    if (isArray(node)) node.forEach((child, index) => visit(child, [...path, index]));
    else if (isObject(node)) {
      for (const [key, child] of Object.entries(node)) visit(child, [...path, key]);

      visitKeys(node, path);
    }
  };

  visit(value, []);

  return current;
};
