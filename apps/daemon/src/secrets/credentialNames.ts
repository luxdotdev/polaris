/** Whether a column or key name names a credential, shared by write redaction and Data output. */
import { sensitive } from "@polaris/client/redact";

// Key parts the shared key redactor doesn't treat as credentials on their own.
const credentialPart =
  /^(?:pwd|pass|passwd|passphrase|pin|otp|totp|hotp|mfa|salt|bearer|hash|digest|dsn|cvv|cvc|ssn|sid)$/;

// A last part that stores the credential named before it: `password_hash`, `private_key_pem`.
const storedAs =
  /^(?:value|hash|digest|seed|salt|b64|base64|raw|enc|encrypted|ciphertext|pem|der|plain|plaintext|text|string|str|base|blob|data|id)$/;

// Credentials named by two or more words, matched on the name's parts joined by `_`.
const credentialPhrase = new RegExp(
  [
    "(?:recovery|backup|verification|reset|auth|authorization|login|magic|otp|mfa|sms|email)_code",
    "connection_(?:string|uri|url)",
    "(?:database|db|postgres|postgresql|mysql|redis|mongo|mongodb|amqp|broker)_(?:url|uri)",
    "session_(?:id|key|cookie)",
    "seed_phrase",
    "security_answer",
    "magic_link",
    "card_number",
    "webhook_secret",
  ].join("|")
);

// A word before a plural that makes it a count or limit: `max_tokens`, `total_keys`.
const quantity =
  /^(?:max|min|num|total|count|limit|used|remaining|input|output|prompt|completion)$/;

const singular = (part: string) =>
  part.length > 3 && part.endsWith("s") && !part.endsWith("ss") ? part.slice(0, -1) : part;

/** The name's words, lower-case; a plural last word is made singular unless it is counted. */
const keyParts = (name: string) => {
  const parts = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((part) => part !== "" && !/^v?\d+$/.test(part));

  const last = parts.length - 1;

  if (last >= 0 && !quantity.test(parts[last - 1] ?? "")) parts[last] = singular(parts[last]!);

  return parts;
};

/** The phrase in the parts joined by `_`, ending the name when `atEnd`. */
const hasPhrase = (parts: ReadonlyArray<string>, atEnd: boolean) =>
  new RegExp(`(?:^|_)(?:${credentialPhrase.source})${atEnd ? "$" : "(?:_|$)"}`).test(
    parts.join("_")
  );

/** Any part names a credential: `access_token`, `pwd`, `otp_seed`, `password_reset_at`. */
export const credentialName = (name: string): boolean => {
  const parts = keyParts(name);

  return (
    sensitive(name) ||
    sensitive(parts.join("_")) ||
    parts.some((part) => credentialPart.test(part)) ||
    hasPhrase(parts, false)
  );
};

const headNamesCredential = (name: string): boolean => {
  const parts = keyParts(name);
  const last = parts.length - 1;

  if (hasPhrase(parts, true)) return true;
  const head = last > 0 && storedAs.test(parts[last]!) ? last - 1 : last;
  const word = parts[head] ?? "";

  if (credentialPart.test(word)) return true;

  return sensitive(word === "key" ? parts.slice(Math.max(0, head - 1), head + 1).join("_") : word);
};

// A last word that makes the name about a credential, not one: `password_reset_at`, `token_type`.
const aboutWord =
  /^(?:at|on|date|time|timestamp|ts|count|expires|expiry|expiration|ttl|length|len|size|enabled|disabled|required|policy|hint|type|kind|status|state|attempts|tries|changed|updated|created|rotated|version|algorithm|algo|format|scope|name|label|prompt|strength|age|rule|field|path|file|ref|arn|consent|reset|valid|verified|sent|used|limit|method|provider|mode|issuer|owner|description|note|url|uri)$/;

/** A word that names a credential by itself: `password`, `token`, `pwd`, `otp`. */
const credentialWord = (word: string) =>
  sensitive(word) || (credentialPart.test(word) && !storedAs.test(word));

const anyCredentialWord = (parts: ReadonlyArray<string>) =>
  parts.some(
    (word, i) =>
      credentialWord(word) || (word === "key" && i > 0 && sensitive(`${parts[i - 1]}_key`))
  );

// Stores whose rows are credentials, whatever their columns are called.
const credentialStore = /^(?:vault|keyring|keystore|keychain|auth|oauth|session|credential)$/;

/** A table or schema whose rows are credentials: `api_tokens`, `secrets.items`, `ssh_keys`, `vault`. */
export const credentialStoreName = (name: string): boolean => {
  const parts = keyParts(name);

  return parts.some((part) => credentialStore.test(part)) || anyCredentialWord(parts);
};

/**
 * Any word names a credential and the last word doesn't make the name about one: `password_old`,
 * `api_key_live`, `password_bcrypt`, `private_key_rsa`, `db_password_ro`.
 */
const qualifiedCredential = (name: string): boolean => {
  const parts = keyParts(name);
  const last = parts.length - 1;

  if (last < 1 || aboutWord.test(parts[last]!) || quantity.test(parts[last - 1]!)) return false;

  return anyCredentialWord(parts);
};

/**
 * The name's last word names a credential (`access_token`, `api_keys`, `private_key_pem`), or an
 * earlier one does before a qualifier (`password_old`); a column about one (`password_reset_at`,
 * `token_count`, `file_hash`) stays visible.
 */
export const credentialHead = (name: string): boolean =>
  headNamesCredential(name) || headNamesCredential(name.toLowerCase()) || qualifiedCredential(name);
