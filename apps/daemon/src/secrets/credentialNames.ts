/** Whether a column or key name names a credential, shared by write redaction and Data output. */
import { sensitive } from "@polaris/client/redact";

// Key parts the shared key redactor doesn't treat as credentials on their own.
const credentialPart = /^(?:pwd|pass|passwd|passphrase|pin|otp|totp|hotp|mfa|salt|bearer)$/;

// A last part that stores the credential named before it: `password_hash`, `otp_seed`.
const storedAs = /^(?:value|hash|digest|seed|salt|b64|base64|raw|enc|encrypted|ciphertext)$/;

const keyParts = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((part) => part !== "" && !/^v?\d+$/.test(part));

/** Any part names a credential: `access_token`, `pwd`, `otp_seed`, `password_reset_at`. */
export const credentialName = (name: string): boolean =>
  sensitive(name) || keyParts(name).some((part) => credentialPart.test(part));

const headNamesCredential = (name: string): boolean => {
  const parts = keyParts(name);
  const last = parts.length - 1;
  const head = last > 0 && storedAs.test(parts[last]!) ? last - 1 : last;
  const word = parts[head] ?? "";

  if (credentialPart.test(word)) return true;

  return sensitive(word === "key" ? parts.slice(Math.max(0, head - 1), head + 1).join("_") : word);
};

/**
 * The name's last word names a credential (`access_token`, `apiKey`, `password_hash`, `PassWord`),
 * so a column about one (`password_reset_at`, `token_count`) stays visible.
 */
export const credentialHead = (name: string): boolean =>
  headNamesCredential(name) || headNamesCredential(name.toLowerCase());
