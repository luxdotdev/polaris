/**
 * How the root stack presents its pushed screens (ADR 0145). Pure, so it is tested: a screen that
 * names no presentation turns modal once a sheet is below it (native-stack's `getModalRouteKeys`).
 */
import { TELEMETRY_TITLE } from "../settings/telemetry/model.ts";

/** Every pushed screen is a card, even when it lands while a sheet is still presented below it. */
export const ROOT_SCREEN_OPTIONS = { headerShown: false, presentation: "card" } as const;

/** The native large title, over content that scrolls beneath it. */
export const LARGE_TITLE = {
  headerTransparent: true,
  headerShadowVisible: false,
  headerLargeTitleEnabled: true,
  headerLargeTitleShadowVisible: false,
} as const;

/**
 * A Settings page pushed over the tabs. Its back button is named "Back": it may go back to any tab,
 * and the system would otherwise name the tabs' own route, `(tabs)`. Its display mode stays the
 * default, since iOS drops the button's VoiceOver label in `minimal` and `generic`.
 */
const settingsPage = (title: string) => ({
  ...LARGE_TITLE,
  headerShown: true,
  title,
  headerBackTitle: "Back",
});

/** The pages Settings pushes over the tabs, by route name. */
export const SETTINGS_PAGES = [
  { name: "devices", options: settingsPage("Devices") },
  { name: "telemetry", options: settingsPage(TELEMETRY_TITLE) },
] as const;

/** A thread that takes a new agent session's place appears at once: only the rise moves. */
export const threadOptions = (rises: boolean) => ({
  presentation: "card" as const,
  animation: rises ? ("none" as const) : ("default" as const),
});
