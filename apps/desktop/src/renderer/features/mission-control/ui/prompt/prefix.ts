/**
 * Prefixes (DESIGN.md, Mission Control: Footer): a first character that narrows the prompt to
 * one kind and becomes an inverse chip. `@` hosts, `#` workspaces, `>` commands, `?` all keys.
 */
import type { CommandRegistry } from "../../../../routes/commands.ts";
import { desktopOnlyItems } from "../../model/desktopOnly.ts";
import { itemScore } from "../../model/ranking.ts";
import type { ActionItem, MissionItem, PlaceItem } from "../../model/types.ts";
import { HOST_PLACE, WORKSPACE_PLACE } from "../items.ts";

export type Scope = "host" | "workspace" | "commands" | "keys";

export interface Prefix {
  readonly char: string;
  readonly scope: Scope;
  /** The chip's word and the footer's label. */
  readonly label: string;
}

export const PREFIXES: ReadonlyArray<Prefix> = [
  { char: "@", scope: "host", label: "host" },
  { char: "#", scope: "workspace", label: "workspace" },
  { char: ">", scope: "commands", label: "commands" },
  { char: "?", scope: "keys", label: "all keys" },
];

export const prefixOf = (char: string): Prefix | null =>
  PREFIXES.find((p) => p.char === char) ?? null;

export const prefixFor = (scope: Scope): Prefix => {
  const prefix = PREFIXES.find((p) => p.scope === scope);

  if (prefix === undefined) throw new Error(`no prefix for ${scope}`);

  return prefix;
};

/** What each scope's field asks for. */
export const SCOPE_PLACEHOLDER: Readonly<Record<Scope, string>> = {
  host: "Find a host",
  workspace: "Find a workspace",
  commands: "Search commands in the Command Palette",
  keys: "Keys and prefixes",
};

/** When a scope's query matches nothing. */
export const scopeEmpty = (scope: Scope, text: string): string => {
  const kind = scope === "host" ? "host" : "workspace";

  return text === "" ? `No ${kind}s yet` : `No ${kind} matches “${text}”`;
};

const isHost = (item: MissionItem): item is PlaceItem =>
  item.kind === "place" && item.placeId === HOST_PLACE;

const isWorkspace = (item: MissionItem): item is PlaceItem =>
  item.kind === "place" && item.placeId.startsWith(`${WORKSPACE_PLACE}:`);

export const COMMAND_PALETTE_ACTION = "action:command-palette";

const commandsAction = (text: string): ActionItem => ({
  kind: "action",
  id: COMMAND_PALETTE_ACTION,
  action: "command-palette",
  query: text,
  title: "Open the Command Palette",
  aliases: [],
});

/** The rows every word of `text` matches, best first; all of them, as they are, without text. */
export const ranked = (items: ReadonlyArray<MissionItem>, text: string) => {
  if (text === "") return items;

  return items
    .flatMap((item) => {
      const score = itemScore(text, item);

      return score === null ? [] : [{ item, score }];
    })
    .toSorted((a, b) => b.score - a.score)
    .map((s) => s.item);
};

/** A scope's rows for its text: its kind only, all of them while the text is empty. */
export const scopedResults = (
  items: ReadonlyArray<MissionItem>,
  scope: Scope,
  text: string,
  commands?: Pick<CommandRegistry, "palette">
): ReadonlyArray<MissionItem> => {
  switch (scope) {
    case "host":
      return ranked(items.filter(isHost), text);
    case "workspace":
      return ranked(items.filter(isWorkspace), text);
    case "commands": {
      // Only the signed-in Web App contributes this command to its registry.
      const signOut = commands?.palette().find((entry) => entry.id === "web.signOut");

      const web: ActionItem[] = signOut
        ? [
            {
              kind: "action",
              id: `action:${signOut.id}`,
              action: "web.signOut",
              query: text,
              title: signOut.title,
              aliases: signOut.keywords,
            },
          ]
        : [];

      return [commandsAction(text), ...ranked(web, text), ...desktopOnlyItems(text)];
    }

    case "keys":
      return [];
  }
};
