/**
 * Views and View Presets (CONTEXT.md, View Preset; DESIGN.md, Views and View Presets): which
 * top-level views sit in the title bar on this Client. Hiding one never takes its tools from agents.
 */
import { Schema } from "effect";

/** Every top-level view, in the mode switch's order. */
export const VIEW_IDS = [
  "orchestrate",
  "review",
  "edit",
  "data",
  "traces",
  "requests",
  "vulnerabilities",
  "exposure",
] as const;

export const ViewId = Schema.Literals(VIEW_IDS);

export type ViewId = typeof ViewId.Type;

/** The view that can never be hidden. */
export const ALWAYS_SHOWN: ViewId = "orchestrate";

export const PRESET_IDS = ["minimal", "full-stack", "security", "all-in"] as const;

export const ViewPresetId = Schema.Literals(PRESET_IDS);

export type ViewPresetId = typeof ViewPresetId.Type;

export const VIEW_PRESETS: Readonly<Record<ViewPresetId, ReadonlyArray<ViewId>>> = {
  minimal: ["orchestrate", "edit"],
  "full-stack": ["orchestrate", "review", "edit", "data", "traces", "requests"],
  security: ["orchestrate", "review", "edit", "vulnerabilities", "exposure"],
  "all-in": VIEW_IDS,
};

export const DEFAULT_PRESET: ViewPresetId = "full-stack";

/** The preset that last filled the views, and the views now shown; Custom when they differ. */
export const ViewsSetting = Schema.Struct({
  preset: ViewPresetId,
  visible: Schema.Array(ViewId).check(Schema.isMaxLength(VIEW_IDS.length)),
});

export type ViewsSetting = typeof ViewsSetting.Type;

export const DEFAULT_VIEWS: ViewsSetting = {
  preset: DEFAULT_PRESET,
  visible: VIEW_PRESETS[DEFAULT_PRESET],
};

/** The views in the switch, in its order; Orchestrate always among them. */
export const visibleViews = (setting: ViewsSetting): ReadonlyArray<ViewId> =>
  VIEW_IDS.filter((id) => id === ALWAYS_SHOWN || setting.visible.includes(id));

/** Whether the views no longer match the preset that filled them. */
export const isCustom = (setting: ViewsSetting): boolean => {
  const shown = visibleViews(setting);
  const preset = VIEW_PRESETS[setting.preset];

  return shown.length !== preset.length || shown.some((id) => !preset.includes(id));
};

/** A preset fills the views once; later edits keep it as their origin. */
export const applyPreset = (preset: ViewPresetId): ViewsSetting => ({
  preset,
  visible: VIEW_PRESETS[preset],
});

/** Shows or hides one view; Orchestrate stays shown. */
export const toggleView = (setting: ViewsSetting, id: ViewId, shown: boolean): ViewsSetting => {
  if (id === ALWAYS_SHOWN) return setting;
  const rest = visibleViews(setting).filter((view) => view !== id);

  return {
    preset: setting.preset,
    visible: VIEW_IDS.filter((view) => (view === id ? shown : rest.includes(view))),
  };
};

/** A view's place in the switch, 0-based, or null while it is hidden. */
export const viewPosition = (setting: ViewsSetting, id: ViewId): number | null => {
  const at = visibleViews(setting).indexOf(id);

  return at === -1 ? null : at;
};

let current: ViewsSetting = DEFAULT_VIEWS;

/** The views this process last heard; the keymap numbers ⌘1–⌘n from them. */
export const getViews = (): ViewsSetting => current;

export const setViews = (value: ViewsSetting) => {
  current = value;
};
