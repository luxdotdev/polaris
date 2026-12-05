import { setKeybindingOverrides } from "../shared/keybindingResolution.ts";
import { DEFAULT_VIEWS, setViews } from "../shared/views.ts";
import type { Settings } from "./settings.ts";

/** What the native menu's accelerators follow: the user's keybindings and the views' places. */
export const applyKeymap = (settings: Settings) => {
  setKeybindingOverrides(settings.keybindings ?? {});
  setViews(settings.views ?? DEFAULT_VIEWS);
};
