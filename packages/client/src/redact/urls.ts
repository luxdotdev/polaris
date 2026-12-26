import { paddedToken, querySecret, sensitive, vendorToken } from "./keys.ts";
import { isPlainLogin, serviceScheme } from "./commands.ts";
import { isWeakName, nameField, weakCredential } from "./pairs.ts";
import { closeOf, endOf, marker, openLength, type Span, valueEnd } from "./scan.ts";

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

// `?password='x'`: a quote after `=` opens a value, unless what closes a string or an attribute follows.
const quotedPart = String.raw`(?<==)(?:'(?![\s+),;:\]}<>.\\]|$)[^'\r\n]+'?|"(?![\s+),;:\]}<>.\\]|$)[^"\r\n]+"?)`;

// The URL up to a first quoted value, and the rest.
const urlPattern = new RegExp(
  String.raw`(${urlStart}[^\s<>"']+)((?:${quotedPart}[^\s<>"']*)*)`,
  "gi"
);

const singleUrl = new RegExp(String.raw`${urlStart}[^\s<>"']+`, "gi");

const quotedParts = new RegExp(`(${quotedPart})`);

const entityQuote = "&(?:quot|apos|#0{0,4}3[49]|#x0{0,4}2[27]);";

// `?password=&quot;x&quot;` once its value, empty before the `&`, was hidden.
const entityValue = new RegExp(
  String.raw`(?<==\[redacted\])${entityQuote}(?![\s+),;:\]}<>.&]|$)[^&]{1,1024}(?:${entityQuote})?`,
  "gi"
);

// In free text a URL ends before a glued `;key=`, `,key=`, `|key=` or `)key=`, before the next URL of a
// list when that has a login, at an escape or an encoded quote, but not at an encoded `&` or `=` (V-253).

// Plain runs are one character class: a group repeated per character overflowed the regex stack (ENG-1516).
const urlRest = String.raw`(?:[^\s<>"'\\;,|)]+|(?<=&(?:amp|#0{0,4}38|#x0{0,4}26));|(?<!&(?:quot|apos|#0{0,4}3[49]|#x0{0,4}2[27]));(?![\w.%-]+=|${nextLogin})|[,|)](?![\w.%-]+=|${nextLogin})|\\{1,8}(?=u00(?:26|3d))|${loginBackslash})+`;

export const urlToken = new RegExp(`${urlStart}${urlRest}`);

// What follows a quoted value in a URL.
const urlTail = new RegExp(String.raw`(?:(?=[)&?#;,])${urlRest})?`, "iy");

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

// It ends at the last `@`, as drivers split it.
const slashLogin = new RegExp(
  String.raw`(${serviceScheme}:\/\/)[^\s/?#@:]{0,256}:\d{1,5}\/[^\s?#]{0,1024}@(?=[\w[])`,
  "i"
);

const firstSlashLogin = new RegExp(`^${slashLogin.source}`, "i");

// `\u0070assword` in JSON is `password`.
const jsonEscape = /(?<!\\)\\+u([0-9a-f]{4})/gi;

// A key of a JSON object, before its value: `{"password":`, `{\"password\":` or `,password:`.
const jsonKey = /["'{,]\s{0,16}([\w.$-]{1,128})\\{0,8}["']?\s{0,16}:\s{0,16}/g;

const jsonName = /\\{0,8}["']?([\w.$ -]{1,128})/y;

// `https://bob:hunter2@host/` or `https://token@host/` inside a query value; `host:8080/` is no password.
const nestedUserinfo =
  /:\/\/(?:[^\s/?#@]{1,1024}@[\w[]|[^\s/?#@:]{0,256}:(?!\d{0,5}(?:[/?#]|$))[^\s@]{1,1024}@)/;

// `?next=//bob:hunter2@host/`: a login of a URL without its scheme.
const nestedRelative = /^\/\/[^\s/?#@]{1,1024}@[\w[]/;

const nestedUser = /^([\w.-]{1,256}):/;

const nestedLogin = (decoded: string): boolean => {
  if (nestedUserinfo.test(decoded) || nestedRelative.test(decoded)) return true;
  const user = nestedUser.exec(decoded);

  return (
    slashLogin.test(decoded) ||
    (user !== null && isPlainLogin(user[1] ?? "", decoded, user[0].length))
  );
};

const namesValue = (key: string, name: string): boolean =>
  (nameField.test(key) || /^k$/i.test(key)) && sensitive(name);

/** `{"password":"x"}`, `{"pin":1234}` and `{"name":"password","value":"x"}`, with its keys escaped or not. */
const jsonSecret = (json: string): boolean => {
  const plain = json.replace(jsonEscape, (_, code: string) =>
    String.fromCharCode(Number.parseInt(code, 16))
  );

  let named = false;
  let valued = false;

  for (const { 0: found, 1: key = "", index } of plain.matchAll(jsonKey)) {
    const at = index + found.length;

    if (sensitive(key) || weakCredential(key, plain, at) !== undefined) return true;
    jsonName.lastIndex = at;
    named ||= namesValue(key, jsonName.exec(plain)?.[1] ?? "");
    valued ||= /^(?:(?:header)?val(?:ue)?|v)$/i.test(key);
  }

  return named && valued;
};

const nestedSecret = (decoded: string): boolean => {
  if (vendorToken.test(decoded) || nestedLogin(decoded)) return true;

  if (decoded.includes("{") && jsonSecret(decoded)) return true;

  if (!decoded.includes("=")) return false;

  for (const { 0: pair, 1: key = "", index } of decoded.matchAll(nestedKey)) {
    const name = key.slice(key.lastIndexOf(",") + 1);

    if (querySecret(key) || querySecret(name)) return true;

    if (isWeakName(name) && weakCredential(name, decoded, index + pair.length)) return true;
  }

  return false;
};

// A token-shaped value, or a nested URL or query carrying a credential, is secret under any key.
const secretValue = (value: string): boolean =>
  vendorToken.test(value) || layers(value).some(nestedSecret);

// Drivers split userinfo on the last `@`, so a password may hold `/`, `?` or `#`. After a colon, up to
// five digits and a `/` are a port: `host:8080/@scope` can't be told from a password `8080/`.
const scrubFirstLogin = (url: string): string => {
  const plain = /^(\w[\w+.-]*:\/\/)[^/?#]*@/.exec(url) ?? firstSlashLogin.exec(url);

  if (plain) return `${plain[1]}${marker}@${url.slice(plain[0].length)}`;
  const user = /^(\w[\w+.-]*:\/\/)[^/?#@:]*:(?!\d{0,5}(?:[/?#]|$))/.exec(url);
  const at = url.lastIndexOf("@");

  return user === null || at < user[0].length ? url : `${user[1]}${marker}@${url.slice(at + 1)}`;
};

// `https://proxy/https://bob:x@host/`: a login of a URL in the path.
const pathLogin = /:\/\/(?:[^\s/?#]*|[^\s/?#@:]{0,256}:(?!\d{0,5}(?:[/?#]|$))[^\s?#]{1,1024})@/g;

const pathSlashLogin = new RegExp(slashLogin.source, "gi");

const scrubUserinfo = (url: string): string => {
  const safe = scrubFirstLogin(url);
  const query = safe.search(/[?#]/);
  const end = query < 0 ? safe.length : query;

  return (
    safe.slice(0, end).replace(pathSlashLogin, `$1${marker}@`).replace(pathLogin, `://${marker}@`) +
    safe.slice(end)
  );
};

// An encoded letter, digit, `-`, `.` or `_` after a vendor's token goes on with it; `%2F` does not.
const encodedTail = String.raw`%(?:25){0,8}(?:2[dDeE]|3\d|[46][1-9a-fA-F]|[57][0-9aA]|5[fF])[\w%.-]*`;

const pathVendor = new RegExp(`(?:${vendorToken.source})(?:${encodedTail})?`, "g");

// Credentials that live in a path by design: Telegram bot tokens, Slack and Discord webhooks.
const pathSecret =
  /(?<=\/bot\d{3,20}:)[\w-]{20,}|(?<=hooks\.slack\.com\/services\/[^/?#]{1,64}\/[^/?#]{1,64}\/)[^/?#]+|(?<=\/api\/webhooks\/\d{1,32}\/)[^/?#]+/g;

// The start of a value, which is enough to judge it: a path's value goes on to its segment's end.
const MAX_JUDGED = 512;

// The value of a PIN or a seed counts too (V-529).
const isNamed = (name: string, value: string): boolean =>
  sensitive(name) ||
  (isWeakName(name) &&
    layers(value.slice(0, MAX_JUDGED)).some(
      (plain) => weakCredential(name, plain, 0) !== undefined
    ));

// `/token=x/` and `/(password=x)`: a credential name and a value in a path segment (V-259).
const pathSegment = /(?<=[/(])[^/()]+/g;

// `=`, percent-encoded up to nine times, or Gson's `\u003d`.
const segmentEquals = /=|%(?:25){0,8}3d|(?<!\\)\\+u003d/gi;

const segmentKey = /(?:^|[^\w.%-])([\w.%-]{1,128})$/;

// A directory in a stack frame: `file:///app/auth=notes/server.mjs`.
const directoryWord = /^[a-z]{1,12}$/;

const encodedLogin = (segment: string): boolean =>
  segment.includes("%") &&
  layers(segment).some((plain) => plain.includes("://") && nestedLogin(plain));

// Each `=` may be the one after the name: `a%3Dtoken=x`.
const scrubSegment = (segment: string, isFile: boolean): string => {
  if (encodedLogin(segment)) return marker;
  let from = 0;

  for (const { 0: equals, index } of segment.matchAll(segmentEquals)) {
    const key = segmentKey.exec(segment.slice(Math.max(from, index - 129), index))?.[1];

    from = index + equals.length;
    const value = segment.slice(from);

    if (value === "" || value === marker) return segment;

    if (isFile && directoryWord.test(value)) continue;

    if (key !== undefined && layers(key).some((name) => isNamed(name, value))) {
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
  const isFile = /^file:/i.test(url);

  const safe = url
    .slice(0, end)
    .replace(pathSecret, marker)
    .slice(pathStart)
    .replace(pathVendor, marker)
    .replace(pathSegment, (segment) => scrubSegment(segment, isFile));

  return safe === path ? url : url.slice(0, pathStart) + safe + url.slice(end);
};

const holdsPadded = /sntrys_|AT[ACS]TT3/;

// A token whose own `=` would read as a pair's.
const startsPadded = (plain: string): boolean => endOf(paddedToken, plain, 0) > 0;

// One pair with its leading separator of `lead` characters.
const scrubPair = (pair: string, lead: number): string => {
  if (
    holdsPadded.test(pair) &&
    [pair.slice(lead), ...layers(pair.slice(lead))].some(startsPadded)
  ) {
    return pair.slice(0, lead) + marker;
  }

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
    key.split("?").some((name) => querySecret(name) || isNamed(name, value))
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

/** What `scrubUrl` hid, by what it kept: the text between two markers is found again in the URL, unless that is unclear. */
export const hiddenIn = (url: string, safeUrl: string): ReadonlyArray<Span> | undefined => {
  const hidden: Span[] = [];
  const kept = safeUrl.split(marker);
  let at = kept[0]?.length ?? 0;

  for (let index = 1; index < kept.length; index++) {
    const part = kept[index] ?? "";
    const last = index === kept.length - 1;
    const next = last ? url.length - part.length : url.indexOf(part, at);

    if (next < at) return;
    hidden.push({ start: at, end: next });
    at = next + part.length;
  }

  return hidden;
};

const endsInEquals = new RegExp(`(?:${segmentEquals.source}|${encodedEquals})$`, "i");

// What may follow the quote that closes a string or an attribute, or a glued shell word.
const closesQuote = /^(?:$|[\s+),;:\]}<>.\\])/;

// Stands for the URL that the text after a quoted value was cut from: its path, or its query after a `&`.
const baseFor = (rest: string): string => (rest.startsWith("&") ? "https://x/?" : "https://x/");

const weakWord = /^[\w-]{4,256}$/;

// Whether a URL up to its last `=` names a credential, for a value that may need its own shape (V-529).
const namesQuoted = (url: string, value: string): boolean =>
  scrubUrl(url + (weakWord.test(value) ? value : "0")).endsWith(marker);

// The quoted value at `at` after a URL that ends in `=`: where it ends, and whether it is secret.
const quotedAt = (text: string, at: number, url: string) => {
  const open = openLength(text, at);

  if (open === 0 || !endsInEquals.test(url) || closesQuote.test(text.charAt(at + open))) return;
  const close = closeOf(text, at, false);
  const value = close > at ? text.slice(at + open, close - open) : "";

  if (namesQuoted(url, value)) return { end: valueEnd(text, at, "word"), secret: true };

  return close > at ? { end: close, secret: secretValue(value) } : undefined;
};

/**
 * What to hide after a URL that ends before a quoted value, `Users(name='x')?token=y`: that value, and
 * any in the rest of the URL. `once` reads the first value only.
 */
export const quotedRest = (text: string, from: number, url: string, once: boolean) => {
  const hidden: Span[] = [];
  let before = url;
  let end = from;

  for (let next = quotedAt(text, end, before); next !== undefined;) {
    if (next.secret) hidden.push({ start: end, end: next.end });
    const start = next.end;

    end = endOf(urlTail, text, start);

    if (once) break;
    const rest = text.slice(start, end);
    const base = baseFor(rest);

    before = base + rest;

    for (const span of hiddenIn(before, scrubUrl(before)) ?? [
      { start: base.length, end: before.length },
    ]) {
      if (span.end > span.start) {
        hidden.push({
          start: start + span.start - base.length,
          end: start + span.end - base.length,
        });
      }
    }

    next = quotedAt(text, end, before);
  }

  return { hidden, end };
};

/** `?password=[redacted]` without its marker: the value stands in quotes after it. */
export const withoutEmptyValue = (safe: string): string =>
  safe.endsWith(marker) ? safe.slice(0, -marker.length) : safe;

const withoutQuotes = (quoted: string): string =>
  quoted.slice(1, quoted.length > 1 && quoted.at(-1) === quoted[0] ? -1 : undefined);

// A quoted value under any other name: a secret by itself, or text that may hold a URL.
const scrubOther = (quoted: string): string =>
  secretValue(withoutQuotes(quoted)) ? marker : redactUrls(quoted);

// The rest holds quoted values and what is between them: a value goes whole when its name is secret.
const scrubQuoted = (_: string, url: string, rest: string): string => {
  const safe = [scrubUrl(url).replace(entityValue, "")];

  if (rest === "") return safe.join("");

  // The first value stands after the URL's `=`.
  const parts = `=${rest}`.split(quotedParts);
  let before = url;

  for (let index = 1; index < parts.length; index += 2) {
    const quoted = parts[index] ?? "";
    const secret = namesQuoted(before, withoutQuotes(quoted));
    const after = parts[index + 1] ?? "";

    if (secret) safe.push(withoutEmptyValue(safe.pop() ?? ""), marker);
    else safe.push(scrubOther(quoted));
    const base = baseFor(after);

    before = base + after;
    safe.push(scrubUrl(before).replace(entityValue, "").slice(base.length));
  }

  // The login of a URL inside a quoted value may hold the quote that seemed to close it.
  return safe.join("").replace(singleUrl, scrubUrl);
};

/** Preserve URL spelling, paths and stack-frame locations; only credentials are replaced. */
export const redactUrls = (text: string): string =>
  text.includes("://") ? text.replace(urlPattern, scrubQuoted) : text;
