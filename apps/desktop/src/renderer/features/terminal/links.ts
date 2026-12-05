/**
 * Clickable links in terminal output: plain URLs and OSC 8 hyperlinks open in the browser on
 * ⌘-click (Ctrl-click off macOS), so a plain click still selects text. Only web links open.
 */
import { keyPlatformOf, modifierLabel } from "../../../shared/chord.ts";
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

/** The hint over a link that opens, since a plain click only selects ("Ctrl-click to open"). */
export const linkHint = (text: string, platform: ClientPlatform): string | null =>
  externalUrl(text) === null
    ? null
    : `${modifierLabel("CmdOrCtrl", keyPlatformOf(platform))}-click to open`;

const HINT_CLASS =
  "rounded-control border-hairline bg-surface-raised text-caption text-text-default shadow-float pointer-events-none fixed z-50 flex h-6 items-center border px-2 whitespace-nowrap";

/** A tooltip-styled hint that follows the pointer over a terminal's links. */
export const linkHinter = (platform: () => ClientPlatform) => {
  let shown: HTMLDivElement | null = null;

  const leave = () => {
    shown?.remove();
    shown = null;
  };

  const hover = (event: MouseEvent, text: string) => {
    const words = linkHint(text, platform());

    leave();

    if (words === null) return;
    shown = document.createElement("div");
    shown.className = HINT_CLASS;
    shown.dataset["testid"] = "terminal-link-hint";
    shown.textContent = words;
    shown.style.left = `${event.clientX + 8}px`;
    shown.style.top = `${event.clientY + 16}px`;
    document.body.append(shown);
  };

  return { hover, leave };
};
