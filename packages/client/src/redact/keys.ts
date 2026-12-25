// A key part that names a credential wherever it appears in the key.
const strongWord =
  /password|passwd|passphrase|passcode|pswd|credential|apikey|privatekey|accesskey|accountkey|cookie|mnemonic|secret(?:s|key)?$|authorization$|^pwd$/;

// A key part that names a credential only as the key's last part (`max_tokens` is a count).
const weakWord =
  /token$|^o?auth$|^authentication$|session$|sessid$|^(?:sessionid|signature|sig|pass|pw|sid|jsessionid|jwt|otp|csrf|xsrf|(?:src|dest)?(?:store|key)pass|(?:src|dest|new|old)pass)$/;

// The header a web server sends a session's id in; a bare `sessionId` names a record (V-258).
const sessionHeader = /(?:^|[.\s])x[-_]session[-_](?:id|token)$/i;

// `key` names a credential after any qualifier but these, which name lookups and orderings.
const harmlessQualifier =
  /^(?:primary|foreign|sort|partition|cache|public|idempotency|idempotent|unique|composite|row|map|dict|hash|dedup|dedupe|lookup|group|routing|object|bucket|file|message|i18n|translation|react|list|item|entry|cursor|index|shard|sharding|join|natural|surrogate|candidate|alternate|query|search|sequence|order|page|range|hot|short|cut|any|the|a|this|that|my|each|every|no|which|same|press|music|attribute|attr|field|column|table|s3|gcs|blob|redis|kms|form|component|registry|metadata|meta|config|settings|label|tag|event)$/;

const codeQualifier =
  /^(?:recovery|backup|verification|otp|mfa|totp|2fa|auth|reset|login|security|pairing|access)$/;

// `password_policy` and `secret_name` describe a credential without holding one.
const metadataWord =
  /^(?:policy|policies|consent|name|names|length|rules?|required|hint|expiry|expires|expiration|ttl|reset|enabled|count|path|file|type|ref|arn|prompt|strength|age|label|field|format|stdin|manager)$/;

// `pageToken`, `cancellationToken`, `eos_token`: a cursor, a signal or a vocabulary entry.
const harmlessToken =
  /^(?:page|next|continuation|cancel|cancellation|cursor|pagination|bos|eos|pad|unk)$/;

const valueSuffix = /^(?:value|header|string|b64|base64|raw|hash|data|pem)$/;

const mixedCase = /[a-z0-9][A-Z]/;

const keyParts = (key: string): string[] =>
  key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((part) => part !== "");

// `TOKEN_2`, `token2` and `api_key_v2` name the same credential as `TOKEN` and `api_key`.
const withoutVersion = (parts: ReadonlyArray<string>): ReadonlyArray<string> => {
  let end = parts.length;

  while (end > 1 && /^v?\d+$/.test(parts[end - 1] ?? "")) end--;

  return parts.slice(0, end).map((part) => part.replace(/(?<=[a-z])\d+$/, ""));
};

const qualifiedWord = (word: string, qualifier: string | undefined): boolean => {
  if (word === "key") return qualifier !== undefined && !harmlessQualifier.test(qualifier);

  return word === "code" && codeQualifier.test(qualifier ?? "");
};

// A credential word that a capital letter inside it does not split: `PassWord`, `passWd`, `SecRet`.
const wholeWord =
  /password|passwd|passphrase|passcode|pswd|credential|cookie|mnemonic|secrets?$|authorization$|^pwd$/;

const lastWord = new RegExp(`(?:${weakWord.source}|key$)`);

// `sessionId` and `sId` name a record, however they are qualified; `sessId` and `jSessionId` name the
// cookies `sessid` and `JSESSIONID` (ADR 0157).
const recordId = /(?:(?<!(?<![A-Za-z])j|(?<![A-Z])J)[sS]essionI[dD]|(?<![a-z])sId)[^A-Za-z0-9]*$/;

/** The same words in a mixed-case spelling that breaks them: `PassWord`, `ToKen`, `ApiKEy` (V-559). */
const brokenWord = (key: string, tail: string): boolean => {
  const parts = withoutVersion(
    key
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((part) => part !== "")
  );

  if (parts.some((part) => wholeWord.test(part))) return true;
  const last = parts.at(-1) ?? "";
  const word = lastWord.exec(last)?.[0] ?? "";

  if (word.length <= tail.length || recordId.test(key)) return false;
  const qualifier = last.slice(0, -word.length) || parts.at(-2);

  if (word === "key") return qualifiedWord(word, qualifier);

  return word !== "token" || !harmlessToken.test(qualifier ?? "");
};

/** Match credential words on key-part boundaries: `authToken` and `API_KEY`, not `author` or `input_tokens`. */
export const sensitive = (key: string): boolean => {
  const parts = withoutVersion(keyParts(key));
  const last = parts.length - 1;

  if (last > 0 && metadataWord.test(parts[last] ?? "")) return false;

  if (sessionHeader.test(key) || parts.some((part) => strongWord.test(part))) return true;
  const head = valueSuffix.test(parts[last] ?? "") ? last - 1 : last;
  const word = parts[head] ?? "";

  // `PAGE_TOKEN` in an environment is a credential for a page.
  if (word === "token" && /[a-z]/.test(key) && harmlessToken.test(parts[head - 1] ?? ""))
    return false;

  return (
    weakWord.test(word) ||
    qualifiedWord(word, parts[head - 1]) ||
    (mixedCase.test(key) && brokenWord(key, parts[last] ?? ""))
  );
};

export const querySecret = (key: string) =>
  sensitive(key) || /^(sig|code|key|x-amz-.*)$/i.test(key);

// Vendors' own prefixes. A bare `sk-` needs a digit or a known second word: `sk-learn` is a library.
const vendorTokens = [
  String.raw`sk-(?:(?:ant|proj|live|test|svcacct|admin|or)-[\w-]+|(?=[\w-]{0,64}\d)[\w-]{16,}|\w{32,})`,
  String.raw`[sr]k_(?:live|test)_\w+`,
  String.raw`github_pat_\w+`,
  String.raw`gh[pousr]_\w+`,
  String.raw`glpat-[\w-]+`,
  String.raw`xox[a-z]-[\w-]+`,
  String.raw`xapp-\d[\w-]{8,}`,
  String.raw`AIza[\w-]{20,}`,
  String.raw`ya29\.[\w-]{16,}`,
  "npm_[A-Za-z0-9]{20,}",
  "hf_[A-Za-z0-9]{20,}",
  "whsec_[A-Za-z0-9+/]{20,}",
  String.raw`SG\.[\w-]{16,}\.[\w-]{16,}`,
  "SK[0-9a-f]{32}",
  "do[opr]_v1_[0-9a-f]{32,}",
  String.raw`pypi-AgE[\w-]{16,}`,
  "lin_(?:api|oauth)_[A-Za-z0-9]{20,}",
  "AGE-SECRET-KEY-1[A-Z0-9]{40,}",
  String.raw`vercel_blob_rw_\w{16,}`,
].join("|");

// A header that carries a certificate (`x5c`) is long; the cap keeps a run of `eyJ-` linear.
const jwt = String.raw`(?<![A-Za-z0-9])eyJ[\w-]{0,4096}\.[\w-]+\.[\w-]+`;

// An org token can contain `=` inside its payload, before the separator and secret.
export const sentryOrgToken = /sntrys_[A-Za-z0-9+/]{16,}={0,2}_[A-Za-z0-9+/]{43}(?![\w+/-])/y;

const newerTokens = [
  "apify_api_[A-Za-z0-9_-]{20,}",
  "cf(?:ut|at|k)_[A-Za-z0-9_-]{40,}",
  "dckr_pat_[A-Za-z0-9_-]{15,}",
  "pscale_(?:pw|tkn)_[A-Za-z0-9_-]{32,}",
  "glsa_[A-Za-z0-9]{32}_[a-f0-9]{8}",
  "glc_[A-Za-z0-9_-]{20,}",
  "xai-[A-Za-z0-9_]{80}",
  "tskey-(?<!-tskey-)(?:[A-Za-z0-9-]{16,256}--TL[A-Za-z0-9+/]{16,}-[A-Za-z0-9+/]{43}(?![+/])|[A-Za-z0-9-]{16,}(?!\\+))",
  sentryOrgToken.source,
  "tvly-[A-Za-z0-9_-]{20,}",
  "FlyV1 fm2_[A-Za-z0-9_+/-]{32,}={0,2}(?![+/=])",
  String.raw`1//(?<![./-]1//)[A-Za-z0-9_-]{40,509}(?!/)`,
  "ntn_[A-Za-z0-9_-]{32,}",
  String.raw`r8_(?=[\w-]{0,36}\d)[\w-]{37}`,
  "shp(?:at|ca|pa|ss)_[a-f0-9]{32}",
  "sbp_[a-f0-9]{40}",
  "ops_eyJ[A-Za-z0-9_-]{100,}",
  "pplx-[A-Za-z0-9]{40,}",
  "CFPAT-[A-Za-z0-9_-]{40,}",
  "duffel_(?:live|test)_[A-Za-z0-9_=-]{40,}",
  String.raw`hv[sbr]\.[\w-]{24,}`,
  String.raw`sk\.eyJ[\w-]{16,}\.[\w-]{16,}`,
  String.raw`sl\.(?:[uB]\.)?[\w-]{60,}`,
  String.raw`snyk_[us]at\.[\w-]{4,}\.[\w.-]{16,}`,
  "sq0(?:atp|csp)-[A-Za-z0-9_-]{22,}",
  "wandb_v1_[A-Za-z0-9_-]{32,}",
  "APA91b[A-Za-z0-9_-]{100,}",
].join("|");

// Digits and both cases: what a random body has and a name like `re_exported_names` has not.
const mixedBody = (characters: string, least: number): string =>
  `(?=[a-zA-Z_-]{0,64}[0-9])(?=[a-z0-9_-]{0,64}[A-Z])(?=[A-Z0-9_-]{0,64}[a-z])[${characters}]{${least},512}`;

// Prefixes short enough to start an ordinary name; a file's extension after one makes it a file.
const mixedTokens = [
  `(?:gsk|nfp|secret|exa|fly|rnd|dd[pw]|pnu|vc[pikar]|pcsk|lmsq)_${mixedBody("A-Za-z0-9_", 24)}`,
  `expo_${mixedBody("A-Za-z0-9_-", 24)}`,
  `exa-${mixedBody("A-Za-z0-9", 32)}`,
  `re_${mixedBody("A-Za-z0-9_", 24)}`,
  `rzp_(?:live|test)_${mixedBody("A-Za-z0-9", 14)}`,
  `(?:napi|zpka)_(?=[A-Za-z_]{0,32}[0-9])[A-Za-z0-9_]{32,}`,
  `EAA${mixedBody("A-Za-z0-9_-", 56)}`,
  `EZ[AT]K${mixedBody("A-Za-z0-9", 54)}`,
  `(?:LTAI|AKID)${mixedBody("A-Za-z0-9", 16)}`,
].join("|");

/** An Atlassian token whole, with the checksum after its `=`. */
const atlassianToken = "AT[ACS]TT3[A-Za-z0-9_-]{40,}(?:=[0-9A-F]{8})?";

// Microsoft Entra marks a client secret in its middle, not at its start.
const entraSecret = String.raw`(?<![\w~.-])[\w~.-]{3}\dQ~[\w~.-]{31,}`;

/** An AWS key id, also glued to a word: `idAKIA…`. In the scanner, which ignores case, `isKeyId` checks it. */
export const keyId = /(?<![A-Z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])/;

/** Tokens that hold an `=`, which would read as a key's separator. */
export const paddedToken = new RegExp(`${sentryOrgToken.source}|${atlassianToken}(?![\\w-])`, "y");

export const vendorToken = new RegExp(
  String.raw`(?:\b(?:(?:${vendorTokens})\b|(?:${newerTokens}|${atlassianToken})(?![\w-])|(?:${mixedTokens})(?![\w-]|\.\w))|${jwt}\b|${entraSecret}|${keyId.source})`
);

// Names of tools that are no words of prose. The shell runs any name; free text needs this evidence.
export const toolName =
  /^(?:curl|wget|npm|npx|pnpm|yarn|bun|bunx|deno|python[\d.]*|pip[\d.]*|uv|uvx|ruby|perl|php|java|mvn|gradlew?|cargo|rustc|git|gh|glab|docker(?:-compose)?|podman|kubectl|helm|terraform|tofu|pulumi|ansible(?:-playbook)?|aws|gcloud|az|doctl|psql|pg_dump|pg_restore|mysql\w*|mariadb\w*|mongo\w*|redis-cli|sqlite3|sqlcmd|ssh|scp|sftp|rsync|sshpass|ssh-(?:add|keygen|copy-id)|openssl|gpg|keytool|bash|sh|zsh|dash|ksh|pwsh|powershell|sudo|doas|env|nohup|setsid|xargs|awk|sed|grep|egrep|rg|jq|yq|tar|unzip|gunzip|gzip|base64|chmod|chown|mkdir|rmdir|rm|mv|cp|ln|ls|cd|pwd|touch|tee|printf|echo|eval|exec|nc|ncat|netcat|socat|telnet|nslookup|dig|crontab|launchctl|systemctl|journalctl|osascript|pbcopy|pbpaste|brew|apt|apt-get|dnf|yum|apk|dpkg|vercel|railway|flyctl|heroku|wrangler|netlify|tsx|ts-node|vite|jest|vitest|pytest|cmake|gcc|clang|swiftc|xcodebuild|xcrun|turbo|eslint|prettier|tsc|whoami|uname|mktemp|kill(?:all)?|pkill|httpie|vault|smbclient|ldap\w+|mosquitto_\w+)$/;

// Tools whose names are also words: commands only beside other evidence.
export const toolWord =
  /^(?:make|test|find|sort|cat|head|tail|time|open|set|read|service|host|node|go|watch|install|cut|more|less|diff|which|type|command|at|join|split|date|sleep|wait|unset|su|id|true|false|source|trap|swift|next|just|task|yes|dd|df|du|ps|http|https|zip|rar|for|case|function|\.|\[|\[\[)$/;

export const declares = /^(?:export|declare|typeset|readonly|local)$/;

export const interpreter = /(?:^|\/)(?:bash|sh|zsh|dash|ksh|fish|eval|su|ssh|watch|trap)$/;

export const reserved = /^(?:if|then|elif|else|while|until|do|time|coproc|[!{])$/;

export const assignment = /^([A-Za-z_]\w*)(?:\[[^\]]{0,64}\])?\+?=/;

export const path =
  /^(?:(?:~|\.{1,2})\/[\w.@-]{2}|\/(?:usr|bin|sbin|tmp|opt|home|Users|var|etc|private|dev|srv|root|mnt|proc|System|Library|Applications|Volumes)\/)/;

export const option = /^-{1,2}[A-Za-z]/;

// `"id" | "name"` lists strings.
export const quotedName = /^(["']).*\1$/s;

// `touch${IFS}/tmp/x`: a blank that only the shell makes one.
export const blankName = /\$\{?IFS\b/;

export const says = /^(?:echo|printf|print)$/;

export const unsaid = /^-[neEr]{1,3}$|^["']?\$\{?\w+\}?["']?$/;

export const flagFirst = /^-/;

export const variable = /^[A-Z][A-Z0-9_]*=/;

/** Programs that run code in their own language, given as an argument. */
const runtime =
  /(?:^|\/)(?:node|nodejs|bun|deno|tsx|ts-node|python[\d.]*|perl[\d.]*|ruby[\d.]*|php[\d.]*|lua|osascript|pwsh|powershell)$/;

const codeOption = /^(?:-[A-Za-z]*[cerpE]|--(?:eval|print)|-Command)$/;

const codeInOption = /^(?:-[A-Za-z]*[cerpE](?=["'])|["']?--(?:eval|print)=)/;

/** How many words before a quoted one are read; past them, a runtime's argument is taken for code. */
export const MAX_OPTIONS = 64;

/** Whether a quoted word is that code: only the runtime's own options, and their operands, stand before. */
export const opensProgram = (before: ReadonlyArray<string>, word: string): boolean => {
  const plain = before.map((text) => text.replace(/["']/g, ""));
  const options = plain.slice(plain.findLastIndex((text) => runtime.test(text)) + 1);
  const own = options.every((text, at) => text.startsWith("-") || options[at - 1]?.startsWith("-"));

  if (options.length === plain.length || !own) return false;

  if (before.length === MAX_OPTIONS) return true;

  return codeOption.test(options.at(-1) ?? "") || codeInOption.test(word);
};
