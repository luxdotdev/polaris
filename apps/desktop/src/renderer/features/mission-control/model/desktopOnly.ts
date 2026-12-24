/**
 * Commands a Client without a capability can't run (the Web App: terminals, the Editor), listed
 * under `>` dimmed and marked "Desktop App only" instead of vanishing (ENG-1705).
 */
import type { ClientCapability } from "../../../../shared/clientCapabilities.ts";
import { hasClientCapability } from "../../bridge.ts";
import { itemScore } from "./ranking.ts";
import type { DesktopOnlyFeature, DesktopOnlyItem } from "./types.ts";

const ITEMS: ReadonlyArray<DesktopOnlyItem> = [
  {
    kind: "desktop-only",
    id: "desktop-only:terminal",
    title: "Open terminal",
    aliases: ["terminal", "shell", "pty"],
    feature: "terminal",
  },
  {
    kind: "desktop-only",
    id: "desktop-only:editor",
    title: "Open in Editor",
    aliases: ["editor", "edit", "file", "code"],
    feature: "editor",
  },
];

const CAPABILITY: Readonly<Record<DesktopOnlyFeature, ClientCapability>> = {
  terminal: "terminal",
  editor: "editor",
};

/** The preview's heading, per feature. */
export const DESKTOP_ONLY_TITLE: Readonly<Record<DesktopOnlyFeature, string>> = {
  terminal: "Terminals open in the Desktop App",
  editor: "The Editor opens in the Desktop App",
};

export const DESKTOP_ONLY_BODY =
  "The Web App has agent sessions, approvals, Review and constellations. Terminals, the Editor and the browser are in the Desktop App.";

/** Matching rows for `text`, only for features this Client lacks; none in the Desktop App. */
export const desktopOnlyItems = (
  text: string,
  has: (capability: ClientCapability) => boolean = hasClientCapability
): ReadonlyArray<DesktopOnlyItem> =>
  ITEMS.filter(
    (item) => !has(CAPABILITY[item.feature]) && (text === "" || itemScore(text, item) !== null)
  );
