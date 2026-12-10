// A key part that names a credential wherever it appears in the key.
const strongWord =
  /password|passwd|passphrase|passcode|pswd|credential|apikey|privatekey|accesskey|accountkey|cookie|mnemonic|secret(?:s|key)?$|authorization$|^pwd$/;

// A key part that names a credential only as the key's last part (`max_tokens` is a count).
const weakWord =
  /token$|^o?auth$|^authentication$|session$|sessid$|^(?:sessionid|signature|sig|pass|pw|sid|jsessionid|jwt|otp|csrf|xsrf|(?:store|key|src|dest|new|old)pass)$/;

// `key` names a credential after any qualifier but these, which name lookups and orderings.
const harmlessQualifier =
  /^(?:primary|foreign|sort|partition|cache|public|idempotency|idempotent|unique|composite|row|map|dict|hash|dedup|dedupe|lookup|group|routing|object|bucket|file|message|i18n|translation|react|list|item|entry|cursor|index|shard|sharding|join|natural|surrogate|candidate|alternate|query|search|sequence|order|page|range|hot|short|cut|any|the|a|this|that|my|each|every|no|which|same|press|music|attribute|attr|field|column|table|s3|gcs|blob|redis|kms|form|component|registry|metadata|meta|config|settings|label|tag|event)$/;

const codeQualifier =
  /^(?:recovery|backup|verification|otp|mfa|totp|2fa|auth|reset|login|security|pairing|access)$/;

// `password_policy` and `secret_name` describe a credential without holding one.
const metadataWord =
  /^(?:policy|policies|consent|name|names|length|rules?|required|hint|expiry|expires|expiration|ttl|reset|enabled|count|path|file|type|ref|arn|prompt|strength|age|label|field|format)$/;

const valueSuffix = /^(?:value|header|string|b64|base64|raw|hash|data|pem)$/;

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

/** Match credential words on key-part boundaries: `authToken` and `API_KEY`, not `author` or `input_tokens`. */
export const sensitive = (key: string): boolean => {
  const parts = withoutVersion(keyParts(key));
  const last = parts.length - 1;

  if (last > 0 && metadataWord.test(parts[last] ?? "")) return false;

  if (parts.some((part) => strongWord.test(part))) return true;
  const head = valueSuffix.test(parts[last] ?? "") ? last - 1 : last;
  const word = parts[head] ?? "";

  return weakWord.test(word) || qualifiedWord(word, parts[head - 1]);
};

export const querySecret = (key: string) =>
  sensitive(key) || /^(sig|code|key|x-amz-.*)$/i.test(key);

export const vendorToken =
  /\b(?:sk-[\w-]+|[sr]k_(?:live|test)_\w+|github_pat_\w+|gh[pousr]_\w+|glpat-[\w-]+|xox[a-z]-[\w-]+|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{20,}|npm_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|eyJ[\w-]{0,256}\.[\w-]+\.[\w-]+)\b/;
