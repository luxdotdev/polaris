/** Settings → Views copy (Paper "Polaris — View Presets", VP1–VP4): each view and preset in words. */
import { acceleratorLabel, type KeyPlatform } from "../../../../shared/chord.ts";
import {
  resolveKeybindings,
  type KeybindingOverridesValue,
} from "../../../../shared/keybindingResolution.ts";
import { defaultKeymapFor } from "../../../../shared/keymap.ts";
import { VIEW_COMMANDS } from "../../../../shared/keymapView.ts";
import type { ClientCapability } from "../../../../shared/clientCapabilities.ts";
import { hasClientCapability } from "../../bridge.ts";
import {
  isCustom,
  VIEW_IDS,
  VIEW_PRESETS,
  visibleViews,
  type ViewId,
  type ViewPresetId,
  type ViewsSetting,
} from "../../../../shared/views.ts";

export interface ViewCopy {
  /** Its name in Settings and the palette ("Orchestrator", "Editor"). */
  readonly name: string;
  /** Its segment in the title bar's mode switch ("Orchestrate", "Edit"). */
  readonly label: string;
  readonly caption: string;
}

export const VIEW_COPY: Readonly<Record<ViewId, ViewCopy>> = {
  orchestrate: {
    name: "Orchestrator",
    label: "Orchestrate",
    caption: "Start, watch and steer agent sessions",
  },
  review: {
    name: "Review",
    label: "Review",
    caption: "Each agent session's changes, ranked by risk",
  },
  edit: { name: "Editor", label: "Edit", caption: "Read and edit each workspace's code" },
  data: {
    name: "Data",
    label: "Data",
    caption: "A checkout's databases and what agents ran on them",
  },
  traces: {
    name: "Traces",
    label: "Traces",
    caption: "Traces and profiles from code run in a session",
  },
  requests: {
    name: "Requests",
    label: "Requests",
    caption: "Saved HTTP requests, linked to their traces",
  },
  vulnerabilities: {
    name: "Vulnerabilities",
    label: "Vulnerabilities",
    caption: "A workspace's vulnerabilities and sweeps",
  },
  exposure: {
    name: "Exposure",
    label: "Exposure",
    caption: "What each service lets anyone reach without signing in",
  },
};

export const PRESET_NAMES: Readonly<Record<ViewPresetId, string>> = {
  minimal: "Minimal",
  "full-stack": "Full-stack",
  security: "Security",
  "all-in": "All-in",
};

const names = (views: ReadonlyArray<ViewId>) => views.map((id) => VIEW_COPY[id].name);

/** "Traces", "Traces and Data", "Data, Traces and Requests". */
const spoken = (items: ReadonlyArray<string>) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** What each view needs beyond the Client's base; views on Desktop App only RPCs need `localHostRpcs`. */
const VIEW_CAPABILITY: Partial<Readonly<Record<ViewId, ClientCapability>>> = {
  edit: "editor",
  data: "localHostRpcs",
  traces: "localHostRpcs",
  requests: "localHostRpcs",
  vulnerabilities: "localHostRpcs",
  exposure: "localHostRpcs",
};

/** Whether this Client can show `id`: the Web App has no Editor and no Desktop App only views (ENG-1705). */
export const viewOffered = (
  id: ViewId,
  has: (capability: ClientCapability) => boolean = hasClientCapability
): boolean => {
  const capability = VIEW_CAPABILITY[id];

  return capability === undefined || has(capability);
};

/** The views this Client can show. */
export const offeredViews = (ids: ReadonlyArray<ViewId>): ReadonlyArray<ViewId> =>
  ids.filter((id) => viewOffered(id));

/** The views this Client leaves to the Desktop App, in order; none in the Desktop App. */
export const desktopOnlyViews = (): ReadonlyArray<ViewId> =>
  VIEW_IDS.filter((id) => !viewOffered(id));

/** The Web App's note under Settings → Views: "Data, Traces and Requests are in the Desktop App." */
export const desktopOnlyViewsNote = (): string | null => {
  const missing = names(desktopOnlyViews());

  if (missing.length === 0) return null;

  return `${spoken(missing)} ${missing.length === 1 ? "is" : "are"} in the Desktop App.`;
};

/** A preset tile's list of its views. */
export const presetCaption = (preset: ViewPresetId) =>
  preset === "all-in" ? "Every view" : names(offeredViews(VIEW_PRESETS[preset])).join(", ");

/** The Custom tile's caption: how to get there, or what changed from its origin. */
export const customCaption = (setting: ViewsSetting): string => {
  if (!isCustom(setting)) return "Change any view below";
  const origin = offeredViews(VIEW_PRESETS[setting.preset]);
  const shown = offeredViews(visibleViews(setting));
  const added = shown.filter((id) => !origin.includes(id));
  const removed = origin.filter((id) => !shown.includes(id));
  const parts = [`From ${PRESET_NAMES[setting.preset]}`];

  if (added.length > 0) parts.push(`plus ${spoken(names(added))}`);

  if (removed.length > 0) parts.push(`without ${spoken(names(removed))}`);

  return parts.join(", ");
};

/**
 * Each view's shortcut label ("⌘4"), or "" while it has none. Pure in its inputs, so a memoized
 * render recomputes it when the views or keybindings change.
 */
export const viewShortcuts = (
  views: ViewsSetting,
  overrides: KeybindingOverridesValue,
  platform: KeyPlatform
): Readonly<Record<ViewId, string>> => {
  const { bindings } = resolveKeybindings(defaultKeymapFor(platform, views), overrides, platform);

  const label = (id: ViewId) =>
    acceleratorLabel(bindings.find((b) => b.id === VIEW_COMMANDS[id])?.keys[0], platform) ?? "";

  // SAFETY: the entries are one per ViewId, from VIEW_IDS itself.
  return Object.fromEntries(VIEW_IDS.map((id) => [id, label(id)])) as Record<ViewId, string>;
};
