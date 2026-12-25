/**
 * Asks one site for its icon: `/favicon.ico`, then what its front page's head names. Never a
 * favicon service, which would learn every site the user's agents read (ADR 0169).
 */
import type { Favicon } from "../../shared/faviconContract.ts";
import { type IconCodec, faviconOf } from "./image.ts";
import { iconLinks } from "./links.ts";
import type { SiteGet } from "./network.ts";

const ICON_BYTES = 256 * 1024;

/** A page's head is at the front; the rest of it is never read. */
const HEAD_BYTES = 64 * 1024;

const ICON = {
  accept: "image/png,image/x-icon,image/jpeg",
  maxBytes: ICON_BYTES,
  past: "refuse",
} as const;

const HEAD = { accept: "text/html", maxBytes: HEAD_BYTES, past: "keep" } as const;

/** Null when the site has no icon Polaris reads; rejects when it can't be reached. */
export const siteIcon =
  (get: SiteGet, codec: IconCodec) =>
  async (host: string, signal: AbortSignal): Promise<Favicon | null> => {
    const iconAt = async (url: URL) => {
      const reply = await get(url, ICON, signal);

      return reply === null ? null : faviconOf(reply.bytes, codec);
    };

    const usual = await iconAt(new URL(`https://${host}/favicon.ico`));

    if (usual !== null) return usual;
    const page = await get(new URL(`https://${host}/`), HEAD, signal);

    if (page === null) return null;

    for (const link of iconLinks(new TextDecoder().decode(page.bytes), page.url)) {
      const icon = await iconAt(link);

      if (icon !== null) return icon;
    }

    return null;
  };
