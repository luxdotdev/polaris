import { querySecret, sensitive, vendorToken } from "./keys.ts";
import { marker } from "./scan.ts";

const urlPattern = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+/gi;

// In free text a URL ends before a glued `;key=`, `,key=`, `|key=` or `)key=`, and at an escape.
// Plain runs are one character class: a group repeated per character overflowed the regex stack (ENG-1516).
export const urlToken =
  /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/(?:[^\s<>"'\\;,|)]+|[;,|)](?![\w.%-]+=)|\\(?![nrt"'`\\]))+/;

// Where the first pair starts: `?`, `&`, `#`, `;`, Go's `\u0026`, or a `,` before `key=`.
const firstPair = /[?&#;]|\\+u0026|,(?=[\w.%+-]+=)/i;

// Later pairs: a `?` after the first belongs to the value it is in.
const nextPair = /[&#;]|\\+u0026|,(?=[\w.%+-]+=)/gi;

// `=`, or Gson's `\u003d`.
const pairEquals = /=|\\+u003d/i;

const nestedKey = /(?:^|[?&#;])([^=&#;?]{1,256})=/g;

const escapes = /(?:%[0-9a-f]{2})+/gi;

const decodeRun = (run: string): string => {
  try {
    return decodeURIComponent(run);
  } catch {
    return run;
  }
};

// A stray `%` must not keep the valid escapes around it encoded.
const decode = (value: string): string => {
  const spaced = value.replace(/\+/g, " ");

  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced.replace(escapes, decodeRun);
  }
};

const MAX_LAYERS = 8;

/** Each decoding of a percent-encoded text, until it stops changing: `pass%2577ord` is `password` (V-250). */
const layers = (value: string): ReadonlyArray<string> => {
  const decoded = [decode(value)];

  for (let depth = 1; depth < MAX_LAYERS && decoded[depth - 1]?.includes("%") === true; depth++) {
    const next = decode(decoded[depth - 1] ?? "");

    if (next === decoded[depth - 1]) break;
    decoded.push(next);
  }

  return decoded;
};

// A key of a JSON object: `{"password":`, `{\"password\":` or `,password:`.
const jsonKey = /["'{,]\s{0,16}([\w.$-]{1,128})\\{0,8}["']?\s{0,16}:/g;

const nestedSecret = (decoded: string): boolean => {
  if (vendorToken.test(decoded)) return true;

  if (decoded.includes("{")) {
    for (const nested of decoded.matchAll(jsonKey)) if (sensitive(nested[1] ?? "")) return true;
  }

  if (!decoded.includes("=")) return false;

  for (const nested of decoded.matchAll(nestedKey)) if (querySecret(nested[1] ?? "")) return true;

  return false;
};

// A token-shaped value, or a nested URL or query carrying a credential, is secret under any key.
const secretValue = (value: string): boolean => layers(value).some(nestedSecret);

// Drivers split userinfo on the last `@`, so a password may hold `/`, `?` or `#`.
const scrubUserinfo = (url: string): string => {
  const plain = /^(\w[\w+.-]*:\/\/)[^/?#]*@/.exec(url);

  if (plain) return `${plain[1]}${marker}@${url.slice(plain[0].length)}`;
  const user = /^(\w[\w+.-]*:\/\/)[^/?#@:]*:(?!\d*(?:[/?#]|$))/.exec(url);
  const at = url.lastIndexOf("@");

  return user === null || at < user[0].length ? url : `${user[1]}${marker}@${url.slice(at + 1)}`;
};

const pathVendor = new RegExp(vendorToken.source, "g");

// Credentials that live in a path by design: Telegram bot tokens, Slack and Discord webhooks.
const pathSecret =
  /(?<=\/bot\d{3,20}:)[\w-]{20,}|(?<=hooks\.slack\.com\/services\/[^/?#]{1,64}\/[^/?#]{1,64}\/)[^/?#]+|(?<=\/api\/webhooks\/\d{1,32}\/)[^/?#]+/g;

// The host keeps its name; only the path between it and the query is scanned.
const scrubPath = (url: string): string => {
  const host = url.indexOf("://") + 3;
  const query = url.slice(host).search(/[?#;]/);
  const end = query < 0 ? url.length : host + query;
  const pathStart = url.indexOf("/", host);

  if (pathStart < 0 || pathStart >= end) return url;
  const path = url.slice(pathStart, end);

  const safe = url
    .slice(0, end)
    .replace(pathSecret, marker)
    .slice(pathStart)
    .replace(pathVendor, marker);

  return safe === path ? url : url.slice(0, pathStart) + safe + url.slice(end);
};

// One pair with its leading separator of `lead` characters.
const scrubPair = (pair: string, lead: number): string => {
  const equals = pairEquals.exec(pair);

  if (equals === null || equals.index <= lead) return pair;
  const valueAt = equals.index + equals[0].length;
  const value = pair.slice(valueAt);

  if (value === marker) return pair;

  const named = layers(pair.slice(lead, equals.index)).some((key) =>
    key.split("?").some(querySecret)
  );

  return named || secretValue(value) ? `${pair.slice(0, valueAt)}${marker}` : pair;
};

// Pairs are split by hand: a repeated group over a long query overflowed the regex stack (ENG-1516).
const scrubQuery = (url: string): string => {
  const first = firstPair.exec(url);

  if (first === null) return url;
  const chunks = [url.slice(0, first.index)];
  let start = first.index;
  let lead = first[0].length;
  let changed = false;

  nextPair.lastIndex = start + lead;

  for (;;) {
    const next = nextPair.exec(url);
    const pair = url.slice(start, next?.index ?? url.length);
    const safe = scrubPair(pair, lead);

    changed ||= safe !== pair;
    chunks.push(safe);

    if (next === null) break;
    start = next.index;
    lead = next[0].length;
  }

  return changed ? chunks.join("") : url;
};

export const scrubUrl = (url: string): string => scrubQuery(scrubPath(scrubUserinfo(url)));

/** Preserve URL spelling, paths and stack-frame locations; only credentials are replaced. */
export const redactUrls = (text: string): string =>
  text.includes("://") ? text.replace(urlPattern, scrubUrl) : text;
