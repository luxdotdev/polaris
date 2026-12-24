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

// `sessionId` and `sId` name a record, however they are qualified.
const recordId = /(?:[sS]ess(?:ion)?I[dD]|(?<![a-z])sId)[^A-Za-z0-9]*$/;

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
  "(?:AKIA|ASIA)[A-Z0-9]{16}",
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
  "cfut_[A-Za-z0-9_-]{41,}",
  "dckr_pat_[A-Za-z0-9_-]{15,}",
  "pscale_(?:pw|tkn)_[A-Za-z0-9_-]{32,}",
  "glsa_[A-Za-z0-9]{32}_[a-f0-9]{8}",
  "glc_[A-Za-z0-9_-]{20,}",
  "xai-[A-Za-z0-9_]{80}",
  "tskey-(?<!-tskey-)(?:[A-Za-z0-9-]{16,256}--TL[A-Za-z0-9+/]{16,}-[A-Za-z0-9+/]{43}|[A-Za-z0-9-]{16,})(?![+/])",
  sentryOrgToken.source,
  "tvly-[A-Za-z0-9_-]{20,}",
  "FlyV1 fm2_[A-Za-z0-9_+/-]{32,}={0,2}(?![+/=])",
  String.raw`1//(?<![./-]1//)[A-Za-z0-9_-]{40,509}(?!/)`,
  "ntn_[A-Za-z0-9_-]{32,}",
  String.raw`r8_(?=[\w-]{0,36}\d)[\w-]{37}`,
  "shp(?:at|pa)_[a-f0-9]{32}",
  "sbp_[a-f0-9]{40}",
  "ops_eyJ[A-Za-z0-9_-]{100,}",
].join("|");

export const vendorToken = new RegExp(
  String.raw`(?:\b(?:(?:${vendorTokens})\b|(?:${newerTokens})(?![\w-]))|${jwt}\b)`
);
