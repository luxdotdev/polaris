/** The browser's OS as a `process.platform` value, so the renderer picks the right chords and copy. */
import type { ClientPlatform } from "../../../desktop/src/shared/platform.ts";

export interface NavigatorPlatform {
  readonly platform?: string;
  readonly userAgent?: string;
  readonly userAgentData?: { readonly platform?: string };
}

/** macOS, iPadOS and iOS take the Mac's chords; Windows its own; everything else Linux's. */
export const browserPlatform = (nav: NavigatorPlatform | undefined): ClientPlatform => {
  const hint = [nav?.userAgentData?.platform, nav?.platform, nav?.userAgent]
    .filter((part) => part !== undefined && part !== "")
    .join(" ");

  if (/mac|iphone|ipad|ipod/i.test(hint)) return "darwin";

  if (/win/i.test(hint)) return "win32";

  return "linux";
};
