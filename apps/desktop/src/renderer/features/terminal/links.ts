/**
 * Clickable links in terminal output: plain URLs and OSC 8 hyperlinks open in the browser on
 * ⌘-click (Ctrl-click off macOS), so a plain click still selects text. Only web links open.
 */
import { externalUrl } from "../../../shared/externalUrl.ts";
import type { ClientPlatform } from "../../../shared/platform.ts";

export interface ClickLike {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
}

/** The URL a click on link `text` opens, or null when it opens nothing. */
export const linkToOpen = (
  event: ClickLike,
  text: string,
  platform: ClientPlatform
): string | null => {
  const modified = platform === "darwin" ? event.metaKey : event.ctrlKey;

  return modified ? externalUrl(text) : null;
};
