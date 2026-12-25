import { querySecret, sensitive, vendorToken } from "./keys.ts";
import { isPlainLogin } from "./forms.ts";
import { marker } from "./scan.ts";

// A quote or angle bracket belongs to a password only before more of it: `"https://h:80","a@b"` has none.
const loginQuote = String.raw`\\{0,8}["'<>](?:(?<=:\\{0,8}.)(?=\w)|(?<!:\\{0,8}.)(?![\s,:;}\])>"'<\\]|$))`;

const loginBackslash = String.raw`\\(?!u00(?:22|27)|[nrt"'\x60\\])`;

// `user:password@` before a host; `:8080` before anything else is a port.
const loginWith = (passwordCharacter: string): string =>
  String.raw`[^\s/?#@:"'<>\\,;|)]{0,256}:(?!\d{1,5}(?![\w@$!%^&*~.+=-]))(?:${passwordCharacter}|${loginBackslash}){1,1024}@(?=[\w[-])`;

// In a quoted URL, or list of them, a password may hold anything but that quote (V-559).
const loginInside = (quote: string): string =>
  String.raw`(?<=${quote}[^\s${quote}]{0,256}:\/\/)${loginWith(String.raw`[^\s@/?#${quote}\\]`)}`;

// An `@` and a quote may both be in it.
const loginRest = String.raw`(?:(?:[^\s@/?#"'<>\\,;|)]|["'<>](?=\w)){1,256}@(?=[\w[-]))?`;

const plainLogin = loginWith(String.raw`[^\s@/?#"'<>\\]|${loginQuote}`);

// Kept short: JSC runs a longer pattern without its JIT past a few KiB of some texts, 20x slower.
const urlLogin = `(?:${loginInside('"')}|${loginInside("'")}|${plainLogin})${loginRest}`;

const nextLogin = String.raw`[a-z][a-z0-9+.-]{0,32}:\/\/[^\s/?#@:"'<>\\,;|)]{0,256}:[^\s@/?#]{1,1024}@`;

const urlStart = String.raw`(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/(?:${urlLogin})?`;

const urlPattern = new RegExp(String.raw`${urlStart}[^\s<>"']+`, "gi");

// In free text a URL ends before a glued `;key=`, `,key=`, `|key=` or `)key=`, before the next URL of a
// list when that has a login, at an escape or an encoded quote, but not at an encoded `&` or `=` (V-253).

// Plain runs are one character class: a group repeated per character overflowed the regex stack (ENG-1516).
export const urlToken = new RegExp(
  String.raw`${urlStart}(?:[^\s<>"'\\;,|)]+|(?<=&(?:amp|#0{0,4}38|#x0{0,4}26));|(?<!&(?:quot|apos|#0{0,4}3[49]|#x0{0,4}2[27]));(?![\w.%-]+=|${nextLogin})|[,|)](?![\w.%-]+=|${nextLogin})|\\{1,8}(?=u00(?:26|3d))|${loginBackslash})+`
);

// A run of backslashes is tried once, from its start.
const encodedAmpersand = String.raw`&(?:amp|#0{0,4}38|#x0{0,4}26);|(?<!\\)\\+u0026`;

const encodedEquals = "&(?:equals|#0{0,4}61|#x0{0,4}3d);";

// `&`, `#` or `;`, but not those of an encoded `=`.
const pairMark = `&(?!(?:equals|#0{0,4}61|#x0{0,4}3d);)|#(?!(?:0{0,4}61|x0{0,4}3d);)|(?<!&(?:equals|#0{0,4}61|#x0{0,4}3d));`;

const commaPair = String.raw`,(?=[\w.%+-]+=)`;

// Where the first pair starts: `?`, `&`, `#`, `;`, Go's `\u0026`, HTML's `&amp;`, or a `,` before `key=`.
const firstPair = new RegExp(String.raw`\?|${encodedAmpersand}|${pairMark}|${commaPair}`, "i");

// Later pairs: a `?` after the first belongs to the value it is in.
const nextPair = new RegExp(`${encodedAmpersand}|${pairMark}|${commaPair}`, "gi");

// `=`, Gson's `\u003d`, or HTML's `&#61;`.
const pairEquals = new RegExp(String.raw`=|(?<!\\)\\+u003d|${encodedEquals}`, "i");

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

// A database's or a broker's URL names no file or package with an `@`, so `bob:12345/x@host` is a login;
// in any other URL those digits are the port (ADR 0157). It ends at the last `@`, as drivers split it.
const slashLogin =
  /^((?:postgres(?:ql)?|mysqlx?|mariadb|mongodb|rediss?|valkeys?|amqps?|mssql|sqlserver|cockroachdb|clickhouse|cassandra|nats|smtps?|ldaps?)(?:\+[\w.-]{1,32})?:\/\/)[^\s/?#@:]{0,256}:\d{1,5}\/[^\s?#]{0,1024}@(?=[\w[])/i;

// A key of a JSON object: `{"password":`, `{\"password\":` or `,password:`.
const jsonKey = /["'{,]\s{0,16}([\w.$-]{1,128})\\{0,8}["']?\s{0,16}:/g;

// `https://bob:hunter2@host/` inside a query value; `host:8080/` is no password.
const nestedUserinfo = /:\/\/[^\s/?#@:]{0,256}:(?!\d{0,5}(?:[/?#]|$))[^\s@]{1,256}@/;

// `?next=//bob:hunter2@host/`: a login of a URL without its scheme.
const nestedRelative = /^\/\/[^\s/?#@:]{0,256}:(?!\d{0,5}(?:[/?#]|$))[^\s@/?#]{1,256}@[\w[]/;

const nestedUser = /^([\w.-]{1,256}):/;

const nestedLogin = (decoded: string): boolean => {
  if (nestedUserinfo.test(decoded) || nestedRelative.test(decoded)) return true;
  const user = nestedUser.exec(decoded);

  return (
    slashLogin.test(decoded) ||
    (user !== null && isPlainLogin(user[1] ?? "", decoded, user[0].length))
  );
};

const nestedSecret = (decoded: string): boolean => {
  if (vendorToken.test(decoded) || nestedLogin(decoded)) return true;

  if (decoded.includes("{")) {
    for (const nested of decoded.matchAll(jsonKey)) if (sensitive(nested[1] ?? "")) return true;
  }

  if (!decoded.includes("=")) return false;

  for (const nested of decoded.matchAll(nestedKey)) if (querySecret(nested[1] ?? "")) return true;

  return false;
};

// A token-shaped value, or a nested URL or query carrying a credential, is secret under any key.
const secretValue = (value: string): boolean => layers(value).some(nestedSecret);

// Drivers split userinfo on the last `@`, so a password may hold `/`, `?` or `#`. After a colon, up to
// five digits and a `/` are a port: `host:8080/@scope` can't be told from a password `8080/`.
const scrubFirstLogin = (url: string): string => {
  const plain = /^(\w[\w+.-]*:\/\/)[^/?#]*@/.exec(url) ?? slashLogin.exec(url);

  if (plain) return `${plain[1]}${marker}@${url.slice(plain[0].length)}`;
  const user = /^(\w[\w+.-]*:\/\/)[^/?#@:]*:(?!\d{0,5}(?:[/?#]|$))/.exec(url);
  const at = url.lastIndexOf("@");

  return user === null || at < user[0].length ? url : `${user[1]}${marker}@${url.slice(at + 1)}`;
};

// `https://proxy/https://bob:x@host/`: a login of a URL in the path.
const pathLogin = /:\/\/[^\s/?#@]*@/g;

const scrubUserinfo = (url: string): string => {
  const safe = scrubFirstLogin(url);
  const query = safe.search(/[?#]/);
  const end = query < 0 ? safe.length : query;

  return safe.slice(0, end).replace(pathLogin, `://${marker}@`) + safe.slice(end);
};

// An encoded letter, digit, `-`, `.` or `_` after a vendor's token goes on with it; `%2F` does not.
const encodedTail = String.raw`%(?:25){0,8}(?:2[dDeE]|3\d|[46][1-9a-fA-F]|[57][0-9aA]|5[fF])[\w%.-]*`;

const pathVendor = new RegExp(`(?:${vendorToken.source})(?:${encodedTail})?`, "g");

// Credentials that live in a path by design: Telegram bot tokens, Slack and Discord webhooks.
const pathSecret =
  /(?<=\/bot\d{3,20}:)[\w-]{20,}|(?<=hooks\.slack\.com\/services\/[^/?#]{1,64}\/[^/?#]{1,64}\/)[^/?#]+|(?<=\/api\/webhooks\/\d{1,32}\/)[^/?#]+/g;

// `/token=x/` and `/(password=x)`: a credential name and a value in a path segment (V-259).
const pathSegment = /(?<=[/(])[^/()]+/g;

// `=`, percent-encoded up to nine times, or Gson's `\u003d`.
const segmentEquals = /=|%(?:25){0,8}3d|(?<!\\)\\+u003d/gi;

const segmentKey = /(?:^|[:@!*])([\w.%-]{1,128})$/;

// A short lower-case word names a page (`/password=docs`), not a credential.
const pageWord = /^[a-z]{1,12}$/;

// Each `=` may be the one after the name: `a%3Dtoken=x`.
const scrubSegment = (segment: string): string => {
  let from = 0;

  for (const { 0: equals, index } of segment.matchAll(segmentEquals)) {
    const key = segmentKey.exec(segment.slice(Math.max(from, index - 129), index))?.[1];

    from = index + equals.length;
    const value = segment.slice(from);

    if (value === "" || value === marker) return segment;

    if (key !== undefined && !pageWord.test(value) && layers(key).some(sensitive)) {
      return segment.slice(0, from) + marker;
    }
  }

  return segment;
};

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
    .replace(pathVendor, marker)
    .replace(pathSegment, scrubSegment);

  return safe === path ? url : url.slice(0, pathStart) + safe + url.slice(end);
};

// One pair with its leading separator of `lead` characters.
const scrubPair = (pair: string, lead: number): string => {
  const equals = pairEquals.exec(pair);

  // A bare `#sk-…` or `?sk-…`: the vendor's token alone, or an encoded one with all around it.
  if (equals === null || equals.index <= lead) {
    const safe = pair.replace(pathVendor, marker);

    return safe.length > lead + 8 && secretValue(safe.slice(lead))
      ? pair.slice(0, lead) + marker
      : safe;
  }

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

// A vendor's token as a host label: `https://sk-….example/`.
const scrubHost = (url: string): string => {
  const host = url.indexOf("://") + 3;
  const length = url.slice(host).search(/[/?#;]/);
  const end = length < 0 ? url.length : host + length;

  return url.slice(0, host) + url.slice(host, end).replace(pathVendor, marker) + url.slice(end);
};

const scrubOne = (url: string): string => scrubQuery(scrubPath(scrubHost(scrubUserinfo(url))));

const nextUrl = /[,;|](?=[a-z][a-z0-9+.-]{0,32}:\/\/)/gi;

// `scheme://user:` with no port: its password may hold a separator, so its item goes on to an `@`.
const openLogin = /[a-z][a-z0-9+.-]*:\/\/[^/?#@:]*:(?!\d{0,5}(?:[/?#,;|]|$))/iy;

/** The URLs of a list, `a://…,b://…`, each with its separator; a query or a fragment ends the list (V-559). */
const listItems = (url: string): ReadonlyArray<string> => {
  const query = url.search(/[?#]/);
  const items: string[] = [];
  let start = 0;
  let login = -1;

  for (const { index } of url.matchAll(nextUrl)) {
    if (query >= 0 && index > query) break;

    if (login < start) {
      openLogin.lastIndex = start;
      const at = openLogin.test(url) ? url.indexOf("@", start) : start;

      login = at < 0 ? url.length : at;
    }

    if (login > index) continue;
    items.push(url.slice(start, index + 1));
    start = index + 1;
  }

  return [...items, url.slice(start)];
};

export const scrubUrl = (url: string): string => listItems(url).map(scrubOne).join("");

/** Preserve URL spelling, paths and stack-frame locations; only credentials are replaced. */
export const redactUrls = (text: string): string =>
  text.includes("://") ? text.replace(urlPattern, scrubUrl) : text;
