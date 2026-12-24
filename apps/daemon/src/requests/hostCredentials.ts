/** Which resolved values are credentials, and whether a URL names its host with one. */
import { redactText, sensitive } from "../traces/redact.ts";
import { MIN_SUBSTRING_LENGTH } from "./secretForms.ts";
import { withParts } from "./secretParts.ts";

/** A name ending in one of these says where, not what: `AUTH_HOST`, `TOKEN_URL`. */
const PLACE =
  /(?:^|[_\-. ])(?:host|hostname|domain|subdomain|url|uri|origin|endpoint|region|tenant)$/i;

/** Credential words that `sensitive` leaves out. */
const CREDENTIAL_WORD = /(?:^|[_\-. ])(?:tokens?|pat|jwt)(?:$|[_\-. ])/i;

/** A secret variable's value is a credential by its name, or by its shape (`ghp_…`). */
export const isCredential = (name: string, value: string) => {
  // A whole URL names a host of its own; `credentialsOf` adds the credentials inside it.
  if (value.length < MIN_SUBSTRING_LENGTH || /^[a-z][a-z\d+.-]*:\/\//i.test(value)) return false;

  if (redactText(value) !== value) return true;

  return !PLACE.test(name) && (sensitive(name) || CREDENTIAL_WORD.test(name));
};

const plainWord = (value: string) => /^[a-z]+$/i.test(value);

/** What of a secret variable is a credential: its value, and those inside a URL or JSON value. */
export const credentialsOf = (name: string, value: string) => [
  ...(isCredential(name, value) ? [value] : []),
  ...withParts([value])
    .slice(1)
    .filter((part) => !plainWord(part)),
];

/**
 * The credentials among variables a Request doesn't refer to, which it may still type out. A plain
 * word is left out: with `DB_PASSWORD=postgres`, the host `postgres.internal` is only a host.
 */
export const credentialsIn = (variables: Readonly<Record<string, string>>) =>
  Object.entries(variables)
    .flatMap(([name, value]) => credentialsOf(name, value))
    .filter((value) => !plainWord(value));

/** Where the host is in a URL as written; a parser would already have cut a value holding `/`. */
const hostSpan = (url: string) => {
  const start = /^\s*[a-z][a-z\d+.-]*:[/\\]*/i.exec(url)?.[0].length ?? 0;
  const length = url.slice(start).search(/[/?#\\]/);
  const end = length < 0 ? url.length : start + length;
  const at = url.lastIndexOf("@", end - 1);

  return { start: at >= start ? at + 1 : start, end };
};

const overlaps = (url: string, value: string, host: { start: number; end: number }) => {
  for (let at = url.indexOf(value); at >= 0 && at < host.end; at = url.indexOf(value, at + 1))
    if (at + value.length > host.start) return true;

  return false;
};

/** Whether any credential is part of the host of `url`, as written or as parsed into `origin`. */
export const hostHoldsCredential = (
  url: string,
  origin: string,
  credentials: ReadonlyArray<string>
) => {
  const host = hostSpan(url);

  return credentials.some(
    (value) => overlaps(url, value, host) || origin.toLowerCase().includes(value.toLowerCase())
  );
};
