/** Credentials in command lines and logins: flags, short password flags, `net use`, `user:password@host` and Oracle's `user/password@service`. */
import { sensitive, vendorToken } from "./keys.ts";
import {
  blockBegin,
  closeOf,
  credential,
  endOf,
  isQuote,
  lineEnd,
  nextIndex,
  opaqueCredential,
  openLength,
  pemEnd,
  quotedEnd,
  type Range,
  recent,
  spacedCredential,
  spaces,
  type Span,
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

/**
 * Schemes of databases, brokers and mail servers. Their URLs name no file or package with an `@`, so
 * `bob:12345/x@host` is a login in one; in any other URL those digits are the port (ADR 0157).
 */
export const serviceScheme = String.raw`(?:postgres(?:ql)?|mysqlx?|mariadb|mongodb|rediss?|valkeys?|amqps?|mssql|sqlserver|cockroachdb|clickhouse|cassandra|nats|smtps?|submissions?|imaps?|pop3?s?|ldaps?|mqtts?|kafka|stomps?|pulsar|rabbitmq|activemq|nsq|oracle|db2|couchdb|couchbases?|neo4js?|bolt|memcached|influxdb|redshift|snowflake|trino|presto|hive2?|vertica|firebird|sybase|teradata|singlestore|libsql)(?:\+[\w.-]{1,32})?`;

const loginScheme = `(?:mailto|jdbc|odbc|ssh|scp|sftp|ftps?|ftpes|sips?|xmpp|https?|wss?|telnet|rsync|smb|vnc|rdp|${serviceScheme})`;

// A password may hold a `:` or an `@` too; quotes, brackets and commas end what is read past one.
const passwordRest = String.raw`[^\s/?#"'\x60<>,;|(){}]{1,256}`;

// `//user:pass@host` and scheme-less `user:pass@host`, which `isUserinfo` tells from `to:bob@host`.
export const userinfo = new RegExp(
  String.raw`(?:(?<![\w.:/@-])\/\/[^\s/?#@:]{0,256}:|(?:(?<![\w.:/@-])|(?<=:)(?<=\b${loginScheme}:))[\w.-]{1,256}:(?=[^\s@/?#:]{1,256}@[\w[-]|${passwordRest}@[\w[-]))`
);

const afterScheme = new RegExp(String.raw`\b${loginScheme}:$`, "i");

const isScheme = new RegExp(`^${loginScheme}$`, "i");

// `bob:x@` after a scheme's name: that login is read on its own.
const nextUser = /[\w.-]{1,256}:/y;

// `[2001:db8::7]` and `[fe80::1%en0]`: a colon after the first group tells it from `[12]` or `[abc]`.
const ipv6 = String.raw`\[(?=[\da-fA-F]{0,4}:)[\da-fA-F:.]{2,45}(?:%[\w.~-]{1,64})?\]`;

const port = String.raw`@(?:[\w-]+(?:\.[\w-]+)*|${ipv6})(?::\d|:?\/)`;

const userinfoHost = new RegExp(String.raw`[^\s@/?#:]{1,256}${port}`, "y");

const markedHost = new RegExp(`${passwordRest}${port}`, "y");

// `scm:git:git@h/x` and `12:30:45@h:80`: a source or a time, and no user.
const sourceLabel = /^(?:scm|git|npm|jsr|workspace|patch|link|file|catalog|v?\d[\w.-]*)$/i;

// A command or driver message whose argument is a login at a host.
const connects =
  /(?:\b(?:ssh|scp|sftp|rsync|s?ftp|telnet|curl|wget|connect(?:ed|ing|ion)?)\b[^\r\n;|]*[\s'"(=]|\bmailto:)$/i;

const addressLabel = /^(?:to|from|cc|bcc|by|user|email|mail|mailto|author|contact|login|account)$/i;

// Right after one of these, `user:` is a login too.
const loginNext =
  /\b(?:ssh|scp|sftp|rsync|s?ftp|telnet|curl|wget)(?:[^\S\r\n]+-[\w-]+(?:[^\S\r\n]+\w+)?)*[^\S\r\n]+["']?$/;

// Labels of an address, a package or a record, whose `label:word@host` is no login.
const recordLabel =
  /^(?:to|from|cc|bcc|by|user|e?mail|mailto|author|contact|login|account|reply-to|sender|recipient|owner|assignee|reviewer|maintainer|sips?|xmpp|acct|name|id|[\w.-]{0,64}[-_.](?:by|id|to|from|email|name)|npm|jsr|workspace|patch|link|file|catalog|git|github|gitlab|image|tag|ref|branch|version|v?\d[\w.-]*)$/i;

const octet = String.raw`(?:25[0-5]|2[0-4]\d|1?\d?\d)`;

const address = String.raw`${octet}(?:\.${octet}){3}(?!\.?[\w@=(-])|\[[\da-fA-F:.]{2,45}\]|${ipv6}`;

const plainHost = String.raw`@(?:${address}|(?!sha\d|latest\b|next\b|canary\b)[A-Za-z][\w-]{0,63}(?:\.[\w-]{1,63}){0,8}(?![\w@=(]))`;

// A password and a host: letters and digits, or a symbol, before an address or a name that is no digest
// or version.
const loginAhead = new RegExp(
  String.raw`(?=[^\s@/?#:]{6,256}@)(?=[^\s@\d]{0,256}(?:\d|[!$%^&*~+]))(?=[^\s@A-Za-z]{0,256}[A-Za-z])[^\s@/?#:"'\x60<>,;(){}[\]]{6,256}${plainHost}`,
  "y"
);

// The same where the password holds a `:` or an `@`.
const markedAhead = new RegExp(
  String.raw`(?=[^\s\d!$%^&*~+]{0,256}[\d!$%^&*~+])(?=[^\sA-Za-z]{0,256}[A-Za-z])[^\s/?#"'\x60<>,;|(){}[\]]{6,256}${plainHost}`,
  "y"
);

// A password without a letter: longer than a port, before an address or a name with a dot in it. A `:` or
// an `@` in it is not counted.
const digitsAhead = new RegExp(
  String.raw`(?:[:@]{0,8}[\d!$%^&*~+]){6,256}[:@]{0,8}@(?:${address}|[A-Za-z][\w-]{0,63}(?:\.[\w-]{1,63}){1,8}(?![\w@=(]))`,
  "y"
);

// Labels of a number: `ts:1734567890@node.local`.
const numberLabel =
  /(?:^|[-_.])(?:at|build|count|date|epoch|job|line|offset|order|pid|port|pr|rev|revision|run|seq|size|time|timestamp|ts|uid|gid)$/i;

/** Whether `label:` starts a `user:password@host` with nothing else to say so (V-260). */
export const isPlainLogin = (label: string, text: string, offset: number): boolean =>
  !recordLabel.test(label) &&
  (endOf(loginAhead, text, offset) > offset ||
    (!numberLabel.test(label) &&
      (endOf(digitsAhead, text, offset) > offset || endOf(markedAhead, text, offset) > offset)));

// `a:b@c.d/e`: one character is a placeholder, not a password.
const placeholder = new RegExp(String.raw`[A-Za-z]@(?:[\w.-]+|${ipv6})\/`, "y");

// `node:20-alpine@sha256:0a1b…`: an image's tag and digest.
const imageDigest = /[\w.-]{1,128}@sha(?:256|512):[0-9a-f]{8,}/y;

const hostAhead = new RegExp(
  String.raw`(?:[^\s@/?#:]{1,256}|${passwordRest})@(?=[A-Za-z]|\d{1,3}\.\d{1,3}\.|${ipv6})`,
  "y"
);

/** Whether a `userinfo` match is a login: a port or path follows its host, or a command connects to it. */
export const isUserinfo = (text: string, match: RegExpExecArray, offset: number): boolean => {
  if (match[0].startsWith("//")) return true;
  const label = match[0].slice(0, -1);

  if (endOf(imageDigest, text, offset) > offset) return false;

  const next = text.slice(offset, endOf(nextUser, text, offset));

  const nested = next !== "" && (isScheme.test(next.slice(0, -1)) || sensitive(next));

  // `ssh:bob:x@h` is read from `bob`, `url:jdbc:…` from the scheme, and `bob:token:x` is a key's value.
  if (nested || (next !== "" && (isScheme.test(label) || sourceLabel.test(label)))) return false;

  if (endOf(userinfoHost, text, offset) > offset) {
    return endOf(placeholder, text, offset) === offset;
  }

  if (endOf(markedHost, text, offset) > offset) return true;

  if (isPlainLogin(label, text, offset)) return true;

  if (endOf(hostAhead, text, offset) === offset) return false;
  const before = recent(text, match.index);

  return (addressLabel.test(label) ? loginNext : connects).test(before) || afterScheme.test(before);
};

const relativePassword = /[^\s@/?#]{1,256}(?=@)/y;

// Up to the last `@` before a host.
const password = new RegExp(String.raw`(?:${passwordRest}|[^\s@/?#:]{1,256})(?=@[\w[-])`, "y");

export const userinfoCredential = (text: string, match: RegExpExecArray, offset: number) =>
  credential(
    text,
    offset,
    Math.max(
      endOf(password, text, offset),
      match[0].startsWith("//") ? endOf(relativePassword, text, offset) : offset
    )
  );

const oracleUser = String.raw`(?:\\{0,7}["'])?[\w$#.-]{1,128}(?:\\{0,7}["'])?\/`;

const oracleWord = String.raw`(?:\\{0,7}"[^"\r\n]{1,256}"|[^\s"'@<>;|&]{1,256}(?:@[^\s"'@/<>;|&]{0,256}(?=@)){0,4})`;

// A TNS descriptor: `(DESCRIPTION=(ADDRESS=…))`.
const descriptor = String.raw`\(\s{0,8}(?:DESCRIPTION|ADDRESS)(?:_LIST)?\s{0,8}=`;

// A service's name or address, and no version: `connect actions/checkout@v4` names a package.
const service = String.raw`@(?=\/\/[\w[]|(?!v\d)[A-Za-z]|\d{1,3}(?:\.\d{1,3}){3}|\[|${descriptor})`;

// A service that also tells a login with no word before it.
const addressed = String.raw`@(?:\/\/[\w[]|(?:[A-Za-z][\w-]{0,63}(?:\.[\w-]{1,63}){0,8}|\d{1,3}(?:\.\d{1,3}){3}|${ipv6}):\d{2,5}\/\w|${descriptor})`;

// In quotes around the whole login its password may hold blanks.
const wholeQuoted = (ahead: string): string =>
  ['"', "'"]
    .map(
      (quote) =>
        `(?<=${quote}[\\w$#.-]{1,128}\\/)(?=[^${quote}\\r\\n]{1,256}${ahead}[^${quote}\\r\\n]{0,512}${quote})`
    )
    .join("|");

/**
 * `sqlplus`, whose arguments `oracleCredentials` reads; or a login up to the `/` after its user, in
 * `jdbc:oracle:thin:scott/tiger@//h`, `CONNECT scott/tiger@db` and `scott/tiger@//h:1521/orcl`. A tool's
 * name after a blank and `-` is a flag, not a new start: `rman -rman …` was quadratic (V-557).
 */
export const oracle = new RegExp(
  [
    String.raw`\bjdbc:oracle:\w{1,16}:(?=(?:\\{0,7}["'])?[^\s@/]{1,128}\/(?:\\{0,7}"[^"\r\n]{1,256}"|[^\s@]{1,256})@)${oracleUser}`,
    String.raw`\bjdbc:oracle:\w{1,16}:${oracleUser}(?:${wholeQuoted("@")})`,
    String.raw`(?<![^\S\r\n]-)\b(?:sqlplus|sqlldr|expdp|impdp|rman)(?=[^\S\r\n]+[^\s=:])`,
    String.raw`\bconn(?:ect(?:ed|ing|ion)?)?[^\S\r\n]+(?:(?:to|as|with|using)[^\S\r\n]+)?${oracleUser}(?:(?=${oracleWord}${service})|${wholeQuoted(service)})`,
    // From the `/`, with the user behind it: tried at a user's start, it was tried at every word.
    String.raw`(?:\\{0,7}["'])?\/(?:(?=${oracleWord}${addressed})|${wholeQuoted(addressed)})(?<=(?<![\w.$#/@:-])[A-Za-z][\w$#.-]{0,127}(?:\\{0,7}["'])?\/)`,
  ].join("|")
);

const oraclePassword = /[^\s"']{1,256}(?=@)|[^\s"'@]{1,256}/y;

const oracleQuote = /\\{0,7}["'](?=(?:(?:userid|target|catalog|auxiliary)=)?[\w$#.-]{1,128}\/$)/i;

// The last `@` and a service; an `@` before other text is part of the password.
const oracleService = /@[^\s@]*(?:\s{1,16}as\s{1,16}\w{1,16})?$/i;

// `'scott/ti ger@db'`: the password goes on to the last `@` in the quotes, blanks and all (V-260).
const quotedOracle = (text: string, index: number, offset: number): Range | undefined => {
  const quote = oracleQuote.exec(text.slice(index, offset));

  if (quote === null) return;
  const start = index + quote.index;
  const close = closeOf(text, start, false);
  const end = close > start ? close - quote[0].length : lineEnd(text, offset);
  const at = text.slice(offset, end).search(oracleService);

  return credential(text, offset, at < 0 ? end : offset + at);
};

/** The password after a user's `/`; the login runs from `index` to `offset`. */
const passwordAt = (text: string, index: number, offset: number): Range | undefined => {
  if (openLength(text, offset) === 0) {
    return (
      quotedOracle(text, index, offset) ??
      credential(text, offset, endOf(oraclePassword, text, offset))
    );
  }

  const close = closeOf(text, offset, false);

  return credential(text, offset, close > offset ? close : lineEnd(text, offset));
};

// How many words after a tool's name are read, so a line of tools stays linear.
const MAX_TOOL_WORDS = 64;

const toolLogin = new RegExp(
  String.raw`(?:(?:\\{0,7}["'])?(?:userid|target|catalog|auxiliary)=)?(?:\\{0,7}["'])?${oracleUser}`,
  "iy"
);

// `-s`, `target`, or `dumpfile=out.dmp`.
const toolOption =
  /-{1,2}\w{1,16}(?!\S)|(?:target|catalog|auxiliary|nocatalog)(?!\S)|\/(?!\S)|\w{1,64}=/iy;

const optionFlag = /-{1,2}\w{1,16}(?!\S)/y;

const quotedArgument = /\\{0,7}"[^"\r\n]{0,256}"|'[^'\r\n]{0,256}'/y;

const argumentEnd = /[\s;|&]/g;

const toolName = /(?:sqlplus|sqlldr|expdp|impdp|rman)(?!\S)/iy;

// Past an argument: a quoted one to its quote, any other to a blank or the command's end.
const pastArgument = (text: string, at: number): number => {
  const quoted = endOf(quotedArgument, text, at);

  return quoted > at ? quoted : nextIndex(argumentEnd, text, at);
};

// The end of a login's quotes, which may hold `as sysdba` after its service.
const pastLogin = (text: string, index: number, offset: number, end: number): number => {
  const quote = oracleQuote.exec(text.slice(index, offset));

  return quote === null ? end : Math.max(end, closeOf(text, index + quote.index, false));
};

/** The passwords among a tool's arguments: past its options and their values, up to any other word. */
const toolCredentials = (text: string, offset: number): ReadonlyArray<Range> => {
  const found: Range[] = [];
  let flagged = false;

  for (let from = offset, count = 0; count < MAX_TOOL_WORDS; count++) {
    const at = endOf(spaces, text, from);
    const login = endOf(toolLogin, text, at);

    if (at === from || endOf(toolName, text, at) > at) break;

    if (login > at) {
      const range = passwordAt(text, at, login);

      if (range === undefined) break;
      found.push({ ...range, guessed: true });
      from = nextIndex(argumentEnd, text, pastLogin(text, at, login, range.end));
      flagged = false;
      continue;
    }

    const option = endOf(toolOption, text, at);

    if (option === at && !flagged) break;
    flagged = endOf(optionFlag, text, at) > at;
    from = pastArgument(text, option);

    if (from === at) break;
  }

  return found;
};

const quotedUser = /\\{0,7}["'][\w$#.-]{1,128}\/$/;

// The quote before the user of a login that was found from its `/`, when that quote closes after it.
const loginStart = (text: string, index: number, offset: number): number => {
  const from = Math.max(0, offset - 137);
  const quoted = text[index] === "/" ? quotedUser.exec(text.slice(from, offset)) : null;

  if (quoted === null) return index;
  const start = from + quoted.index;

  return closeOf(text, start, false) > offset ? start : index;
};

/** The passwords of an `oracle` match, which runs from `index` to `offset`. */
export const oracleCredentials = (
  text: string,
  index: number,
  offset: number
): ReadonlyArray<Range> => {
  if (text[offset - 1] !== "/") return toolCredentials(text, offset);
  // No tool, `CONNECT` or driver names this login: only what is around its `/` does.
  const bare = /^(?:\\{0,7}["'])?\/$/.test(text.slice(index, offset));
  const range = passwordAt(text, loginStart(text, index, offset), offset);

  return range === undefined ? [] : [{ ...range, guessed: true, login: bare }];
};
