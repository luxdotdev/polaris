/** Credentials in command lines: flags, `-u user:pass`, short password flags and `net use`. */
import { sensitive, vendorToken } from "./keys.ts";
import {
  blockBegin,
  credential,
  endOf,
  isQuote,
  lineEnd,
  opaqueCredential,
  pemEnd,
  quotedEnd,
  type Range,
  recent,
  spacedCredential,
  type Span,
  spaces,
  valueEnd,
} from "./scan.ts";

export const flag =
  /(?<![\w.-])(?:--[\w.-]+(?==|[^\S\r\n])|-[A-Za-z][\w.-]*(?==|[^\S\r\n]|$)|-[upUPaw](?![\w.-]*=))/;

export const netUse = /\bnet[^\S\r\n]+use\b/;

export const bearerValue = /(?:Bearer|Basic)[^\S\r\n]+(?=[A-Za-z0-9+/_=.-])/iy;

const numericPair = /^\d+:\d+$/;

// The `user:` of an attached or separate `-u` value, looked for only in its first 256 characters.
const userPrefix = /[^\s:'"]{0,256}:/y;

const smbPrefix = /[^\s:%'"]{0,256}[:%]/y;

const userCredential = (
  text: string,
  start: number,
  tokens: RegExp,
  name: string
): Range | undefined => {
  if (!isQuote(text[start])) {
    const prefix = endOf(name === "-U" ? smbPrefix : userPrefix, text, start);

    if (prefix === start) return;
    const end = valueEnd(text, start, "word");

    return numericPair.test(text.slice(start, end)) ? undefined : credential(text, prefix, end);
  }

  const close = quotedEnd(text, start);

  if (close === start) return credential(text, start, lineEnd(text, start));

  tokens.lastIndex = close;
  const colon = text.slice(start, close - 1).indexOf(":");

  return colon < 0 ? undefined : credential(text, start + colon + 1, close - 1);
};

// Which tools take a password after a short flag, attached (`-phunter2`) or separate.
type PasswordContext = {
  readonly attached?: RegExp;
  readonly separate: RegExp;
};

// Up to a separator outside quotes: a backslash escapes, or is literal (`"C:\out\"`), or a quote is left open.
const sameCommand = String.raw`(?:(?:[^\r\n;|&'"\\]|\\(?:\r?\n|[^\r\n])|'[^'\r\n]*'|"(?:[^"\\\r\n]|\\[^\r\n])*")*|(?:[^\r\n;|&'"]|'[^'\r\n]*'|"[^"\r\n]*"|(?<=\\)\r?\n)*|(?:[^\r\n;|&]|(?<=\\)\r?\n)*)`;

const sqlOrZip = new RegExp(String.raw`\b(?:sqlcmd|bcp|zip|unzip)[^\S\r\n]${sameCommand}$`);

const sqlZipOrMosquitto = new RegExp(
  String.raw`${sqlOrZip.source}|\bmosquitto_(?:pub|sub|rr)[^\S\r\n][^\r\n;|&]*$`
);

const opensslEnc = /\bopenssl[^\S\r\n]+enc[^\S\r\n][^\r\n;|&]*$/;

const passwordContext = new Map<string, PasswordContext>([
  [
    "-p",
    {
      attached: new RegExp(
        String.raw`(?:\b(?:mysql|mariadb)\w*\b[^\r\n]*|\bsshpass[^\S\r\n]+(?:-v[^\S\r\n]+)?|\b(?:7z[ar]?|7zz|rar|unrar)[^\S\r\n]${sameCommand})$`,
        "i"
      ),
      separate: /(?:\bsshpass[^\S\r\n]+(?:-v[^\S\r\n]+)?|\b(?:login|mongo\w*)\b[^\r\n]*)$/,
    },
  ],
  [
    "-P",
    {
      attached: sqlOrZip,
      separate: sqlZipOrMosquitto,
    },
  ],
  ["-k", { separate: opensslEnc }],
  ["-a", { attached: /\bredis-cli\b[^\r\n]*$/, separate: /\bredis-cli\b[^\r\n]*$/ }],
  ["-w", { attached: /\bldap\w*\b[^\r\n]*$/, separate: /\bldap\w*\b[^\r\n]*$/ }],
]);

// `http -a bob:x` is HTTPie's `-u`.
const httpie = /(?:^|[\s;|&(])(?:https?|xhs?)[^\S\r\n][^\r\n;|]*$/;

// Over a backslash at a line's end, and past quoted separators in earlier arguments.
const curl = /\bcurl[^\S\r\n](?:[^\r\n]|(?<=\\)\r?\n)*$/;

// `curl -b 'a=1; b=x'` gives cookies; without an `=` the word names a cookie file.
const cookieFlag = (text: string, index: number, start: number): Range | undefined => {
  if (!curl.test(recent(text, index))) return;
  const end = valueEnd(text, start, "word");

  return text.slice(start, end).includes("=") ? credential(text, start, end) : undefined;
};

const passwordFlag = (
  text: string,
  name: string,
  index: number,
  start: number,
  attached: boolean
) => {
  const context = passwordContext.get(name);

  if (context === undefined) return;
  const before = recent(text, index);

  if (!(attached ? context.attached : context.separate)?.test(before)) {
    // Another tool's `-p<value>`: only a value no port or name looks like.
    return attached && name === "-p" ? opaqueCredential(text, start) : undefined;
  }

  return credential(text, start, valueEnd(text, start, "word"));
};

const shortFlag = (
  text: string,
  name: string,
  index: number,
  offset: number,
  tokens: RegExp
): Range | undefined => {
  const attached = !/[\s=]/.test(text[offset] ?? " ");
  const start = attached ? offset : endOf(spaces, text, offset + Number(text[offset] === "="));

  // `$(id -u)||TOKEN=x:y`: the flag's command ended right after it.
  if ((name === "-u" || name === "-U") && !/[)|&;]/.test(text[start] ?? "")) {
    return userCredential(text, start, tokens, name);
  }

  if (name === "-b") return cookieFlag(text, index, start);

  if (name === "-a" && httpie.test(recent(text, index))) {
    return userCredential(text, start, tokens, name);
  }

  return passwordFlag(text, name, index, start, attached);
};

// openssl's `-passin env:NAME` says where the password is.
const passwordSource = /(?:env|file|fd):|stdin\b/y;

const switchValue = /^(?:on|off|true|false|yes|no|[01])$/i;

const flagValue = (text: string, name: string, offset: number): Range | undefined => {
  const start = endOf(spaces, text, offset + Number(text[offset] === "="));

  if (/^-pass(?:in|out)?$/.test(name) && endOf(passwordSource, text, start) > start) return;

  if (!name.startsWith("-D")) {
    return credential(text, start, valueEnd(text, endOf(bearerValue, text, start), "assign"));
  }

  // A Java or CMake definition ends with its shell word, and may be a switch: `-DUSE_AUTH=ON`.
  const end = valueEnd(text, start, "word");

  return switchValue.test(text.slice(start, end)) ? undefined : credential(text, start, end);
};

// `--no-auth ./file` is a switch: it takes no value.
const namesCredential = (name: string, next: string | undefined): boolean =>
  (sensitive(name) && !(name.startsWith("--no-") && next !== "=")) ||
  /^-pass(?:in|out)$/.test(name) ||
  (/^-D./.test(name) && sensitive(name.slice(2)));

/** `--password x`, `-token x`, `-u user:pass`, `-phunter2`; an unknown flag is rescanned inside. */
export const flagCredential = (
  text: string,
  name: string,
  index: number,
  tokens: RegExp
): Range | undefined => {
  const offset = tokens.lastIndex;

  if (vendorToken.test(name)) {
    tokens.lastIndex = index + 1;

    return;
  }

  if (name.length === 2) return shortFlag(text, name, index, offset, tokens);

  if (name === "--pat") return spacedCredential(text, offset + Number(text[offset] === "="));

  if (/^(?:--user|--proxy-user)$/.test(name)) {
    const start = endOf(spaces, text, offset + Number(text[offset] === "="));

    return userCredential(text, start, tokens, name);
  }

  if (namesCredential(name, text[offset])) {
    const range = flagValue(text, name, offset);

    if (range !== undefined) return range;
  }

  if (/^-[upUPaw]/.test(name)) return shortFlag(text, name.slice(0, 2), index, index + 2, tokens);
  tokens.lastIndex = index + 1;
};

/** PowerShell's `ConvertTo-SecureString "x" -AsPlainText`; the match ends before the value. */
export const secureString =
  /\bConvertTo-SecureString[^\S\r\n]+(?:(?:-(?:String|AsPlainText|Force)[^\S\r\n]+){1,4}(?=[^\s$(@-])|(?=["']|[^\s$(@-]{1,256}[^\S\r\n]+-(?:AsPlainText|Force)))/;

export const secureStringCredential = (text: string, offset: number): Range | undefined =>
  credential(text, offset, valueEnd(text, offset, "word"));

export const configSet = /\bconfig(?:ure)?[^\S\r\n]+set(?=[^\S\r\n])/;

const configWord =
  /[^\S\r\n]*(?:"[^"\r\n]{0,256}"|'[^'\r\n]{0,256}'|[^\s=]{1,256})(?=[^\S\r\n]|=)=?/y;

// Beside a flag, which word is the name and which the value is unknown: the rest of the line goes,
// and every PEM block that starts on it or on the line where the last one ends.
const configValue = (text: string, start: number, besideFlag: boolean): Range | undefined => {
  let end = valueEnd(text, start, "word");

  if (!besideFlag && text[start] !== "-") return credential(text, start, end);
  end = Math.max(end, lineEnd(text, start));

  for (let from = start; from < end;) {
    const pem = text.slice(from, end).search(blockBegin);

    if (pem < 0) break;
    from = pemEnd(text, from + pem);
    end = Math.max(end, lineEnd(text, from));
  }

  return credential(text, start, end);
};

/**
 * `aws configure set --profile p aws_secret_access_key x`, `npm config set -- _authToken x`: the word
 * after the name, which may follow flags and their arguments (V-251, V-499).
 */
export const configSetCredential = (text: string, offset: number): Range | undefined => {
  let afterFlag = false;

  for (let at = offset, words = 0; words < 16; words++) {
    const end = endOf(configWord, text, at);
    const word = text.slice(at, end).trim();

    if (word === "") return;

    const isFlag = word.startsWith("-");

    if (sensitive(word)) return configValue(text, endOf(spaces, text, end), afterFlag || isFlag);

    if (!isFlag && !afterFlag) return;
    afterFlag = isFlag && word !== "--";
    at = end;
  }
};

/** `htpasswd -b file user x` and `rclone config create remote type pass x`: a value by its place. */
export const positional =
  /\b(?:htpasswd|rclone[^\S\r\n]+config[^\S\r\n]+(?:create|update|password))(?=[^\S\r\n])/;

// A whole shell word without code or an escape in it.
const plainWord = String.raw`("(?:[^"\\$\`\r\n]|\$(?![({]))*"|'[^'\r\n]*'|(?:[^\s"'\`;|&()<>\\$]|\$(?![({'"])){1,256})(?=[\s;|&)<>"'\`]|$)`;

const argument = new RegExp(String.raw`[^\S\r\n]*${plainWord}`, "y");

// `2>&1` and `>file` may stand between arguments, and are none.
const redirection = new RegExp(
  String.raw`[^\S\r\n]*(?:\d{0,3}|&)(?:>>|>\||[<>]&|<>|<<<|<<-?|[<>])[^\S\r\n]*${plainWord}`,
  "y"
);

// `$PASSWORD` is where the value is.
const shellVariable = /^"?\$\w+"?$/;

const MAX_ARGUMENTS = 32;

type Argument = Span & { readonly word: string };

const argumentsAt = (text: string, offset: number): ReadonlyArray<Argument> => {
  const words: Argument[] = [];

  for (let at = offset, read = 0; read < MAX_ARGUMENTS; read++) {
    const past = endOf(redirection, text, at);

    if (past > at) {
      at = past;
      continue;
    }

    argument.lastIndex = at;
    const word = argument.exec(text)?.[1];

    if (word === undefined) break;
    at = argument.lastIndex;
    words.push({ start: at - word.length, end: at, word });
  }

  return words;
};

// `-b` takes the password as an argument: after the file, unless `-n` prints it, and the user.
const htpasswdValue = (words: ReadonlyArray<Argument>): ReadonlyArray<Argument> => {
  const hasFlag = (letter: string) =>
    words.some(({ word }) => /^-[A-Za-z]/.test(word) && word.includes(letter));

  if (!hasFlag("b")) return [];

  const cost = words.findIndex(({ word }) => /^-[A-Za-z]*[Cr]$/.test(word));

  const plain = words.filter(
    ({ word }, at) => !word.startsWith("-") && (cost < 0 || at !== cost + 1)
  );

  const place = hasFlag("n") ? 1 : 2;

  return plain.slice(place, place + 1);
};

// The first word names the remote, whatever it says.
const rcloneValues = (words: ReadonlyArray<Argument>): ReadonlyArray<Argument> =>
  words.filter((_, at) => {
    const name = words[at - 1]?.word ?? "";

    return at > 1 && /^[\w-]+$/.test(name) && sensitive(name);
  });

export const positionalCredentials = (
  text: string,
  command: string,
  offset: number
): ReadonlyArray<Range> => {
  const words = argumentsAt(text, offset);
  const found = /^htpasswd$/i.test(command) ? htpasswdValue(words) : rcloneValues(words);

  return found.flatMap(({ start, end, word }) => {
    if (shellVariable.test(word)) return [];

    const range = credential(text, start, end);

    return range === undefined ? [] : [{ ...range, guessed: true }];
  });
};

const netUseWord = /[^\S\r\n]*([^\s]+)/y;

// `net use Z: \\host\share hunter2 /user:bob`: the word that is not a device, share or switch.
export const netUseCredential = (text: string, offset: number): Range | undefined => {
  const stop = Math.min(lineEnd(text, offset), offset + 1024);

  for (let at = offset; at < stop;) {
    netUseWord.lastIndex = at;
    const word = netUseWord.exec(text);

    if (word === null || word[1] === undefined) return;
    const start = netUseWord.lastIndex - word[1].length;

    if (!/^(?:\/|\\\\|\*$|[A-Za-z]:$)/.test(word[1]))
      return credential(text, start, netUseWord.lastIndex);
    at = netUseWord.lastIndex;
  }
};
