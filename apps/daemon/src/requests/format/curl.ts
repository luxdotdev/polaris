/** curl both ways: a pasted command to an ad-hoc Request, and a Request to a command with secrets masked. */
import {
  HttpMethod,
  RequestAuth,
  RequestsError,
  type AdHocRequest,
  type HttpHeader,
} from "@polaris/protocol";
import { Match, Predicate, Result, Schema } from "effect";
import { authFromHeaders, authFromValue } from "./auth.ts";
import { shellWords } from "./shellWords.ts";
import { maskSecrets } from "./variables.ts";

const isMethod = Schema.is(HttpMethod);

const DATA = new Set(["-d", "--data", "--data-raw", "--data-binary", "--data-ascii"]);

/** As curl's own escaping: every byte but `A-Za-z0-9-._~` as `%XX`. */
const urlEncode = (text: string) =>
  encodeURIComponent(text).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );

/** `--data-urlencode`: `content`, `=content` or `name=content`, with the content encoded; `@file` forms are refused. */
const urlEncoded = (value: string): string | undefined => {
  const equals = value.indexOf("=");
  const at = value.indexOf("@");

  if (equals < 0) return at < 0 ? urlEncode(value) : undefined;

  if (at >= 0 && at < equals) return undefined;
  const name = value.slice(0, equals);
  const content = urlEncode(value.slice(equals + 1));

  return name === "" ? content : `${name}=${content}`;
};

/** Options that change nothing Polaris sends, with and without a value. */
const IGNORED_FLAGS = new Set([
  "--compressed",
  "-s",
  "--silent",
  "-S",
  "--show-error",
  "-L",
  "--location",
  "-k",
  "--insecure",
  "-i",
  "--include",
  "-v",
  "--verbose",
  "-f",
  "--fail",
  "-g",
  "--globoff",
  "--http1.1",
  "--http2",
]);

const IGNORED_VALUES = new Set(["-o", "--output", "-m", "--max-time", "--connect-timeout"]);

/** Options whose value is a header. */
const HEADER_VALUES = new Map([
  ["-A", "User-Agent"],
  ["--user-agent", "User-Agent"],
  ["-b", "Cookie"],
  ["--cookie", "Cookie"],
  ["-e", "Referer"],
  ["--referer", "Referer"],
]);

interface Draft {
  method?: string;
  url?: string;
  headers: HttpHeader[];
  data: string[];
  json: boolean;
  user?: string;
  bearer?: string;
  /** Lower-cased names a `-H 'Name:'` removed: curl then sends no default for them. */
  removed: Set<string>;
}

const curlError = (message: string, fix = "Paste the command as copied, starting with curl") =>
  new RequestsError({ code: "E-CURL-PARSE", message, fix });

/** `--name=value` and `-Xvalue` split into the option and its value. */
const splitOption = (word: string): [string, string | undefined] => {
  const long = /^(--[^=]+)=(.*)$/s.exec(word);

  if (long) return [long[1]!, long[2]];

  if (/^-[A-Za-z]./s.test(word) && !IGNORED_FLAGS.has(word))
    return [word.slice(0, 2), word.slice(2)];

  return [word, undefined];
};

/** `Name: value`, or `Name;` for an empty value; `Name:` with nothing after is a removal. */
const header = (value: string): HttpHeader | { readonly removes: string } | undefined => {
  const match = /^([^:]+):\s*(.*)$/s.exec(value);

  if (match?.[1])
    return match[2] ? { name: match[1].trim(), value: match[2] } : { removes: match[1].trim() };
  const empty = /^([^:;]+);$/s.exec(value);

  return empty?.[1] ? { name: empty[1].trim(), value: "" } : undefined;
};

const FILE_BODY = "Bodies read from files (@file) aren't supported";

/** A body option's value; a string is an error message. */
const applyData = (draft: Draft, option: string, value: string): string | undefined => {
  const data = option === "--data-urlencode" ? urlEncoded(value) : value;

  if (data === undefined || (value.startsWith("@") && option !== "--data-raw")) return FILE_BODY;
  draft.data.push(data);
  draft.json ||= option === "--json";

  return undefined;
};

/** Applies one option with its value to the draft; a string is an error message. */
const applyValue = (draft: Draft, option: string, value: string): string | undefined => {
  if (option === "-X" || option === "--request") draft.method = value.toUpperCase();
  else if (option === "-H" || option === "--header") {
    const parsed = header(value);

    if (!parsed) return `Not a header: ${value}`;

    if ("removes" in parsed) draft.removed.add(parsed.removes.toLowerCase());
    else draft.headers.push(parsed);
  } else if (DATA.has(option) || option === "--json" || option === "--data-urlencode")
    return applyData(draft, option, value);
  else if (option === "-u" || option === "--user") draft.user = value;
  else if (option === "--oauth2-bearer") draft.bearer = value;
  else if (option === "--url") draft.url = value;
  else if (HEADER_VALUES.has(option))
    draft.headers.push({ name: HEADER_VALUES.get(option)!, value });
  else if (!IGNORED_VALUES.has(option)) return `Unsupported curl option ${option}`;

  return undefined;
};

const takesValue = (option: string) =>
  [
    "-X",
    "--request",
    "-H",
    "--header",
    "-u",
    "--user",
    "--oauth2-bearer",
    "--url",
    "--json",
    "--data-urlencode",
  ].includes(option) ||
  DATA.has(option) ||
  HEADER_VALUES.has(option) ||
  IGNORED_VALUES.has(option);

/** Short flags written together, such as `-sSL`. */
const combinedFlags = (word: string) =>
  /^-[A-Za-z]{2,}$/.test(word) &&
  word
    .slice(1)
    .split("")
    .every((flag) => IGNORED_FLAGS.has(`-${flag}`));

const readOptions = (words: ReadonlyArray<string>): Result.Result<Draft, string> => {
  const draft: Draft = { headers: [], data: [], json: false, removed: new Set() };

  for (let index = 0; index < words.length; index++) {
    const word = words[index]!;

    if (!word.startsWith("-") || word === "-") {
      if (draft.url !== undefined) return Result.fail(`Two URLs: ${draft.url} and ${word}`);
      draft.url = word;
      continue;
    }

    if (IGNORED_FLAGS.has(word) || combinedFlags(word)) continue;
    const [option, inline] = splitOption(word);

    if (!takesValue(option)) return Result.fail(`Unsupported curl option ${option}`);
    const value = inline ?? words[++index];

    if (value === undefined) return Result.fail(`${option} needs a value`);
    const failed = applyValue(draft, option, value);

    if (failed) return Result.fail(failed);
  }

  return Result.succeed(draft);
};

const hasHeader = (headers: ReadonlyArray<HttpHeader>, name: string) =>
  headers.some((item) => item.name.toLowerCase() === name.toLowerCase());

/**
 * curl's own headers unless the command set or removed them: `--json` adds JSON Content-Type
 * and Accept, other data the form Content-Type.
 */
const defaultHeaders = (draft: Draft) => {
  const added = [...draft.headers];
  const unset = (name: string) => !hasHeader(added, name) && !draft.removed.has(name);

  if (draft.json) {
    if (unset("content-type")) added.push({ name: "Content-Type", value: "application/json" });

    if (unset("accept")) added.push({ name: "Accept", value: "application/json" });
  } else if (draft.data.length > 0 && unset("content-type"))
    added.push({ name: "Content-Type", value: "application/x-www-form-urlencoded" });

  return added;
};

/** `-u` splits at the first colon, as curl does: RFC 7617 forbids a colon in the user-id. */
const userAuth = (user: string) => {
  const colon = user.indexOf(":");

  return colon < 0
    ? RequestAuth.cases.Basic.make({ user, password: "" })
    : RequestAuth.cases.Basic.make({ user: user.slice(0, colon), password: user.slice(colon + 1) });
};

const toRequest = (draft: Draft): Result.Result<AdHocRequest, RequestsError> => {
  const method = draft.method ?? (draft.data.length > 0 ? "POST" : "GET");

  if (!draft.url)
    return Result.fail(curlError("The command has no URL", "Add the URL to the command"));

  if (!isMethod(method))
    return Result.fail(
      curlError(
        `Unsupported method ${method}`,
        "Use GET, HEAD, OPTIONS, POST, PUT, PATCH or DELETE"
      )
    );
  const { headers, auth } = authFromHeaders(defaultHeaders(draft));

  // An Authorization header wins over --oauth2-bearer and -u, as in curl.
  const chosen =
    auth ??
    (draft.bearer === undefined
      ? undefined
      : RequestAuth.cases.Bearer.make({ token: draft.bearer })) ??
    (draft.user === undefined ? undefined : userAuth(draft.user));

  const request: AdHocRequest = { method, url: draft.url, headers };

  if (draft.data.length > 0) Object.assign(request, { body: draft.data.join("&") });

  if (chosen) Object.assign(request, { auth: chosen });

  return Result.succeed(request);
};

/** Parses `curl …` as a shell would split it; options it can't honour are errors, not dropped. */
export const parseCurl = (text: string): Result.Result<AdHocRequest, RequestsError> => {
  const words = shellWords(text.trim());

  if (!words)
    return Result.fail(curlError("A quote is never closed", "Close the quote and paste again"));

  if (words[0] !== "curl") return Result.fail(curlError("This isn't a curl command"));
  const draft = readOptions(words.slice(1));

  return Result.flatMap(
    Result.mapError(draft, (message) => curlError(message)),
    toRequest
  );
};

/** Single-quotes a word for a POSIX shell. */
export const shellQuote = (word: string) =>
  /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;

/** A token the Authorization header would read back differently (empty, padded) goes as `--oauth2-bearer`. */
const bearerArgs = (token: string) => {
  const read = authFromValue(`Bearer ${token}`);
  const exact = read !== undefined && Predicate.isTagged(read, "Bearer") && read.token === token;

  return exact ? ["-H", `Authorization: Bearer ${token}`] : ["--oauth2-bearer", token];
};

const authArgs = (auth: RequestAuth) =>
  Match.valueTags(auth, {
    Bearer: ({ token }) => bearerArgs(token),
    Basic: ({ user, password }) => ["-u", `${user}:${password}`],
  });

/** A resolved Request as a curl command, one option per line, with every secret masked. */
export const formatCurl = (request: AdHocRequest, secrets: ReadonlyArray<string> = []) => {
  const parts: string[][] = [["curl"]];

  if (request.method !== "GET" || request.body !== undefined) parts[0]!.push("-X", request.method);
  parts[0]!.push(request.url);

  // curl drops a header written `Name:` with nothing after it; `Name;` sends it empty.
  for (const item of request.headers)
    parts.push(["-H", item.value === "" ? `${item.name};` : `${item.name}: ${item.value}`]);

  if (request.auth) parts.push(authArgs(request.auth));

  if (request.body !== undefined) {
    // Without one, curl would send its form Content-Type that the Request never set.
    if (!hasHeader(request.headers, "content-type")) parts.push(["-H", "Content-Type:"]);
    parts.push(["--data-raw", request.body]);
  }

  return parts
    .map((words) => words.map((word) => shellQuote(maskSecrets(word, secrets))).join(" "))
    .join(" \\\n  ");
};
