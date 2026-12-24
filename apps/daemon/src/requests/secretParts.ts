/** The credentials inside a composite secret: a connection URL's password, a JSON key file's keys. */
import { Predicate, type Schema } from "effect";
import { sensitive } from "../traces/redact.ts";
import { MIN_SUBSTRING_LENGTH } from "./secretForms.ts";

type Json = typeof Schema.Json.Type;

/** Only `JSON.parse`: checking the shape recurses, and a paste may nest thousands deep. */
const parseJson = (text: string): Json => {
  try {
    // SAFETY: JSON.parse returns nothing but Json values.
    return JSON.parse(text) as Json;
  } catch {
    return null;
  }
};

const isArray = (value: Json): value is ReadonlyArray<Json> => Array.isArray(value);

interface Found {
  readonly value: Json;
  /** Whether a credential-named key is above it. */
  readonly credential: boolean;
}

/** What is directly inside an array or object. */
const childrenOf = ({ value, credential }: Found): ReadonlyArray<Found> => {
  if (isArray(value)) return value.map((child) => ({ value: child, credential }));

  if (!Predicate.isObject(value)) return [];

  return Object.entries(value).map(([key, child]) => ({
    value: child,
    credential: credential || sensitive(key),
  }));
};

const valueParts = ({ value, credential }: Found): ReadonlyArray<string> => {
  if (Predicate.isNumber(value)) return credential ? [String(value)] : [];

  if (!Predicate.isString(value)) return [];

  return [...(credential || PEM.test(value) ? [value] : []), ...urlParts(value)];
};

/** Values looked at in one JSON secret, and parts kept from any: a bound on what one paste can cost. */
const MAX_VALUES = 2000;

const MAX_PARTS = 32;

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const PEM = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY/;

/** Userinfo and credential-named query values, as written and decoded. */
const urlParts = (url: string): ReadonlyArray<string> => {
  const [, scheme = "", rest = ""] = /^([a-z][a-z\d+.-]*):\/\/(\S+)$/i.exec(url) ?? [];

  if (rest === "") return [];
  const authority = rest.slice(0, /[/?#]/.exec(rest)?.index ?? rest.length);
  const at = authority.lastIndexOf("@");
  const userinfo = authority.slice(0, Math.max(0, at));
  const colon = userinfo.indexOf(":");
  const user = colon < 0 ? "" : userinfo.slice(0, colon);
  const query = rest.includes("?") ? rest.slice(rest.indexOf("?") + 1).split("#")[0]! : "";

  const values = query.split("&").flatMap((pair) => {
    const equals = pair.indexOf("=");

    return equals > 0 && sensitive(decoded(pair.slice(0, equals))) ? [pair.slice(equals + 1)] : [];
  });

  // `postgres://postgres:postgres@…`: a password that repeats a name in the URL is an ordinary word.
  const ordinary = new Set([user, scheme].map((word) => word.toLowerCase()));

  return [userinfo.slice(colon + 1), ...values]
    .flatMap((value) => [value, decoded(value)])
    .filter((value) => !ordinary.has(value.toLowerCase()));
};

/** Every value under a credential-named key, any private key, and the parts of any URL. */
const jsonParts = (secret: string): ReadonlyArray<string> => {
  const found: Found[] = [{ value: parseJson(secret), credential: false }];

  // Breadth first over a list, so a deeply nested value can't overflow the stack.
  for (let next = 0; next < found.length && next < MAX_VALUES; next++)
    for (const child of childrenOf(found[next]!)) found.push(child);

  return found.slice(0, MAX_VALUES).flatMap(valueParts);
};

/**
 * `secrets`, and the credentials inside each that a command may use alone. A part under six
 * characters is left out: nobody gave it as a secret, and it would match ordinary words.
 */
export const withParts = (secrets: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...new Set(
    secrets.flatMap((secret) => [
      secret,
      ...[...urlParts(secret), ...(/^\s*[[{]/.test(secret) ? jsonParts(secret) : [])]
        .filter((part) => part.length >= MIN_SUBSTRING_LENGTH)
        .slice(0, MAX_PARTS),
    ])
  ),
];
