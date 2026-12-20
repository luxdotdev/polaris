import { querySecret, vendorToken } from "./keys.ts";
import { marker } from "./scan.ts";

const urlPattern = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+/gi;

// In free text a URL ends before a glued `;key=`, `,key=`, `|key=` or `)key=`, and at an escape.
export const urlToken =
  /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/(?:[^\s<>"'\\;,|)]|[;,|)](?![\w.%-]+=)|\\(?![nrt"'`\\]))+/;

const urlPair = /(?:[?&#;]|,(?=[\w.%+-]+=))(?:[^&#;,]|,(?![\w.%+-]+=))*/g;

const nestedKey = /(?:^|[?&#;])([^=&#;?]{1,256})=/g;

const decode = (value: string): string => {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return value;
  }
};

// A token-shaped value, or a nested URL or query carrying a credential, is secret under any key.
const secretValue = (value: string): boolean => {
  const decoded = decode(value);

  if (vendorToken.test(decoded)) return true;

  if (!decoded.includes("=")) return false;

  for (const nested of decoded.matchAll(nestedKey)) if (querySecret(nested[1] ?? "")) return true;

  return false;
};

// Drivers split userinfo on the last `@`, so a password may hold `/`, `?` or `#`.
const scrubUserinfo = (url: string): string => {
  const plain = /^(\w[\w+.-]*:\/\/)[^/?#]*@/.exec(url);

  if (plain) return `${plain[1]}${marker}@${url.slice(plain[0].length)}`;
  const user = /^(\w[\w+.-]*:\/\/)[^/?#@:]*:(?!\d*(?:[/?#]|$))/.exec(url);
  const at = url.lastIndexOf("@");

  return user === null || at < user[0].length ? url : `${user[1]}${marker}@${url.slice(at + 1)}`;
};

const pathVendor = new RegExp(vendorToken.source, "g");

// Credentials that live in a path by design: Telegram bot tokens, Slack and Discord webhooks.
const pathSecret =
  /(?<=\/bot\d{3,20}:)[\w-]{20,}|(?<=hooks\.slack\.com\/services\/[^/?#]{1,64}\/[^/?#]{1,64}\/)[^/?#]+|(?<=\/api\/webhooks\/\d{1,32}\/)[^/?#]+/g;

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
    .replace(pathVendor, marker);

  return safe === path ? url : url.slice(0, pathStart) + safe + url.slice(end);
};

export const scrubUrl = (url: string): string =>
  scrubPath(scrubUserinfo(url)).replace(urlPair, (pair) => {
    const equal = pair.indexOf("=");

    if (equal < 2) return pair;
    const key = decode(pair.slice(1, equal));
    const value = pair.slice(equal + 1);
    const secret = key.split("?").some(querySecret) || secretValue(value);

    return secret && value !== marker ? `${pair.slice(0, equal + 1)}${marker}` : pair;
  });

/** Preserve URL spelling, paths and stack-frame locations; only credentials are replaced. */
export const redactUrls = (text: string): string =>
  text.includes("://") ? text.replace(urlPattern, scrubUrl) : text;
