/** The credentials inside a composite secret: a connection URL's password, a JSON key file's keys. */
import { Predicate, type Schema } from "effect";
import { redactText, sensitive } from "../traces/redact.ts";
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

type JsonObject = Readonly<Record<string, Json>>;

const isObject = (value: Json): value is JsonObject => Predicate.isObject(value);

const isArray = (value: Json): value is ReadonlyArray<Json> => Array.isArray(value);

interface Found {
  readonly value: Json;
  /** Whether a credential-named key is above it. */
  readonly credential: boolean;
}

/** What is directly inside an array or object. */
const childrenOf = ({ value, credential }: Found): ReadonlyArray<Found> => {
  if (isArray(value)) return value.map((child) => ({ value: child, credential }));

  if (!isObject(value)) return [];

  return Object.entries(value).map(([key, child]) => ({
    value: child,
    credential: credential || sensitive(key),
  }));
};

const valueParts = ({ value, credential }: Found): ReadonlyArray<string> => {
  if (Predicate.isNumber(value)) return credential ? [String(value)] : [];

  if (!Predicate.isString(value)) return [];

  return [...(credential ? [value] : []), ...pemParts(value), ...urlParts(value)];
};

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const PEM = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,10}-----([\s\S]*?)(?:-----END|$)/g;

/**
 * Every private key in `text`, on its own, so each is found with other line breaks or without its
 * frame. Line breaks may be written `\n`, and header lines (`DEK-Info: …`) aren't part of a key.
 */
const pemParts = (text: string): ReadonlyArray<string> => {
  const lines = text.replace(/\\r/g, "").replace(/\\n/g, "\n");

  const bodies = [...lines.matchAll(PEM)].map((match) =>
    match[1]!.replace(/^.*:.*$/gm, "").replace(/\s+/g, "")
  );

  return bodies.length === 0 ? [] : [text, lines, ...bodies];
};

/** Query keys that hold a credential though nothing in their name says so (`?key=`, `?sig=`). */
const QUERY_KEY = /^(?:sig|code|key)$/i;

/** Passwords a token given as the user name goes with. */
const PLACEHOLDER = /^(?:|x-oauth-basic|x-access-token|oauth2)$/i;

/** A password with a raw `/`, `?` or `#`, which ends the host for a strict reader but not a driver. */
const LOOSE_USERINFO = /^[^/?#@:]*:(?!\d*(?:[/?#]|$))/;

/** The text before the `@` of a URL's host; more than one when the password may hold a separator. */
const userinfos = (rest: string): ReadonlyArray<string> => {
  const authority = rest.slice(0, /[/?#]/.exec(rest)?.index ?? rest.length);

  if (authority.includes("@")) return [authority.slice(0, authority.lastIndexOf("@"))];

  if (!rest.includes("@") || !LOOSE_USERINFO.test(rest)) return [];

  return [rest.slice(0, rest.indexOf("@")), rest.slice(0, rest.lastIndexOf("@"))];
};

/** The credential in `user:password`: the password, or the user when a token stands there. */
const userinfoParts = (userinfo: string, scheme: string): ReadonlyArray<string> => {
  const colon = userinfo.indexOf(":");

  if (colon < 0) return [userinfo];
  const user = userinfo.slice(0, colon);
  const password = userinfo.slice(colon + 1);

  if (PLACEHOLDER.test(password)) return [user];
  const token = redactText(user) === user ? [] : [user];

  // `postgres://postgres:postgres@…`: a password that repeats a name in the URL is an ordinary word.
  return [user, scheme].some((word) => word.toLowerCase() === password.toLowerCase())
    ? token
    : [password, ...token];
};

const credentialsIn = (pairs: ReadonlyArray<string>): ReadonlyArray<string> =>
  pairs.flatMap((pair) => {
    const equals = pair.indexOf("=");
    const key = decoded(pair.slice(0, Math.max(0, equals)));

    return sensitive(key) || QUERY_KEY.test(key) ? [pair.slice(equals + 1)] : [];
  });

/** Credential-named query values, and properties after a `;` (`jdbc:sqlserver://host;password=…`). */
const queryParts = (rest: string): ReadonlyArray<string> => {
  const query = rest.includes("?") ? rest.slice(rest.indexOf("?") + 1).split("#")[0]! : "";

  return [...credentialsIn(query.split("&")), ...credentialsIn(rest.split(";").slice(1))];
};

interface FoundUrl {
  readonly scheme: string;
  /** What follows `://`. */
  readonly rest: string;
}

const CLOSERS = new Map([
  ['"', '"'],
  ["'", "'"],
  ["`", "`"],
  ["<", ">"],
]);

/** What `text` has after `start`, up to the quote before `start` when it is closed, or a space. */
const urlRest = (text: string, opening: string, start: number) => {
  const rest = /^\S*/.exec(text.slice(start))![0];
  const closing = opening === "" ? -1 : rest.lastIndexOf(CLOSERS.get(opening) ?? "\n");

  return closing < 0 ? rest : rest.slice(0, closing);
};

/**
 * Every URL in `text`, whatever is around it: `jdbc:` before the scheme, quotes, `export NAME=`.
 * One inside another (a redirect in a query) belongs to the outer one.
 */
const urlsIn = (text: string): ReadonlyArray<FoundUrl> => {
  const urls: Array<FoundUrl> = [];
  let from = 0;

  for (let at = text.indexOf("://"); at >= 0; at = text.indexOf("://", from)) {
    let start = at;

    while (start > from && /[a-z\d+.:-]/i.test(text[start - 1]!)) start--;
    const schemes = text.slice(start, at);
    const scheme = schemes.slice(schemes.lastIndexOf(":") + 1);
    const rest = urlRest(text, text[start - 1] ?? "", at + 3);
    from = at + 3 + rest.length;

    if (/^[a-z]/i.test(scheme)) urls.push({ scheme, rest });
  }

  return urls;
};

/** Userinfo and credential-named query values of every URL in `text`, as written and decoded. */
const urlParts = (text: string): ReadonlyArray<string> =>
  urlsIn(text)
    .flatMap(({ scheme, rest }) => [
      ...userinfos(rest).flatMap((userinfo) => userinfoParts(userinfo, scheme)),
      ...queryParts(rest),
    ])
    .flatMap((value) => [value, decoded(value)]);

/** `NAME=value`, with or without `export` and quotes. */
const ASSIGNED =
  /^\s*(?:(?:export\s+)?[A-Za-z_]\w*\s*=\s*)?(["']?)([a-z][a-z\d+.:-]*:\/\/\S+)\1;?\s*$/i;

/** The URL alone, when the secret is one that was pasted with its quotes or its variable's name. */
const wrappedUrl = (secret: string): ReadonlyArray<string> => {
  const url = ASSIGNED.exec(secret)?.[2];

  return url === undefined ? [] : [url];
};

/** Every value under a credential-named key, any private key, and the parts of any URL. */
const jsonParts = (secret: string): ReadonlyArray<string> => {
  const found: Found[] = [{ value: parseJson(secret), credential: false }];

  // Breadth first over a list, so a deeply nested value can't overflow the stack.
  for (let next = 0; next < found.length; next++)
    for (const child of childrenOf(found[next]!)) found.push(child);

  return found.flatMap(valueParts);
};

/**
 * `secrets`, and the credentials inside each that a command may use alone. A part under six
 * characters is left out: nobody gave it as a secret, and it would match ordinary words.
 */
export const withParts = (secrets: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...new Set(
    secrets.flatMap((secret) => [
      secret,
      ...[
        ...wrappedUrl(secret),
        ...urlParts(secret),
        ...pemParts(secret),
        ...(/^\s*[[{]/.test(secret) ? jsonParts(secret) : []),
      ].flatMap((part) => (part.trim().length >= MIN_SUBSTRING_LENGTH ? [part.trim()] : [])),
    ])
  ),
];
