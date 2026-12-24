import { createHash } from "node:crypto";
import { origin } from "./config.ts";

const entry = /<(?:script|link)\b[^>]*?\b(?:src|href)="(\/assets\/[\w.-]+\.(?:js|css))"[^>]*>/g;

/**
 * Pins the one entry script and its stylesheet. Workers, their chunks and wasm load from this origin
 * unpinned (`worker-src 'self'`), so the origin's static assets are trusted code (ADR 0149).
 */
export const pinAssets = (html: string, read: (path: string) => Uint8Array) => {
  let scripts = 0;

  const pinned = html.replace(entry, (tag, path: string) => {
    if (path.endsWith(".js")) scripts++;
    const hash = createHash("sha384").update(read(path)).digest("base64");

    return tag.replace(/^<(script|link)/, `<$1 integrity="sha384-${hash}"`);
  });

  if (scripts !== 1 || (html.match(/<script\b/g) ?? []).length !== 1)
    throw new Error("Expected one Vite script");

  return pinned;
};

export const policy = (html: string, relay: string) => {
  const pin = /<script integrity="(sha384-[a-zA-Z0-9+/]{64})"/.exec(html)?.[1];

  if (!pin) throw new Error("The Web App entry must be integrity-pinned");

  return [
    "default-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
    `script-src '${pin}' 'wasm-unsafe-eval'`,
    "script-src-attr 'none'",
    "style-src 'self'",
    "font-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "worker-src 'self'",
    `connect-src 'self' ${origin(relay, "wss:")}`,
  ].join("; ");
};
