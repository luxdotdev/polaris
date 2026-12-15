/** Settings → Appearance's choices (theme, dark theme and motion), their saved form, and Reduce Motion. */
import { light, midnight, moonlit, type ThemeColours } from "@polaris/ui/tokens";
import { Option, Schema } from "effect";
import { chrome, type MobileChrome } from "./chrome.ts";

/** As the Desktop App's Appearance: "system" follows iOS, "light" and "dark" hold. */
export const ThemeSource = Schema.Literals(["system", "light", "dark"]);

export type ThemeSource = typeof ThemeSource.Type;

/** The dark in use when the theme resolves to dark. */
export const DarkTheme = Schema.Literals(["midnight", "moonlit"]);

export type DarkTheme = typeof DarkTheme.Type;

/** A palette on screen: Light, or one of the darks. */
export const ThemeName = Schema.Literals(["light", "midnight", "moonlit"]);

export type ThemeName = typeof ThemeName.Type;

/** "system" follows iOS Reduce Motion (MX-G: "Follows Reduce Motion"). */
export const MotionPreference = Schema.Literals(["system", "reduced", "full"]);

export type MotionPreference = typeof MotionPreference.Type;

/** A theme's colours: every key of `@polaris/ui/tokens`' Midnight, and the app's chrome. */
export type MobileColours = ThemeColours & MobileChrome;

export const themes: Readonly<Record<ThemeName, MobileColours>> = {
  light: { ...light, ...chrome.light },
  midnight: { ...midnight, ...chrome.midnight },
  moonlit: { ...moonlit, ...chrome.moonlit },
};

export interface Appearance {
  readonly theme: ThemeSource;
  readonly darkTheme: DarkTheme;
  readonly motion: MotionPreference;
}

/** The system's appearance with Midnight as the dark, following the system's Reduce Motion. */
export const defaultAppearance: Appearance = {
  theme: "system",
  darkTheme: "midnight",
  motion: "system",
};

/** The choice that holds one palette whatever iOS's appearance (galleries, development links). */
export const holdTheme = (name: ThemeName): Pick<Appearance, "theme"> & Partial<Appearance> =>
  name === "light" ? { theme: "light" } : { theme: "dark", darkTheme: name };

/** The palette for a choice and iOS's appearance; with no system answer the app stays dark, as desktop. */
export const resolveTheme = (
  appearance: Pick<Appearance, "theme" | "darkTheme">,
  system: "light" | "dark" | null | undefined
): ThemeName => {
  const scheme = appearance.theme === "system" ? (system ?? "dark") : appearance.theme;

  return scheme === "light" ? "light" : appearance.darkTheme;
};

const decodeAppearance = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      theme: Schema.optionalKey(Schema.Unknown),
      darkTheme: Schema.optionalKey(Schema.Unknown),
      motion: Schema.optionalKey(Schema.Unknown),
    })
  )
);

const isSource = Schema.is(ThemeSource);

const isDark = Schema.is(DarkTheme);

const isMotion = Schema.is(MotionPreference);

/** The saved choices; each one unreadable (missing, or a newer build's) falls back on its own. */
export const parseAppearance = (text: string | null): Appearance => {
  const saved = text === null ? Option.none() : decodeAppearance(text);

  return Option.match(saved, {
    onNone: () => defaultAppearance,
    onSome: ({ theme, darkTheme, motion }) => ({
      theme: isSource(theme) ? theme : defaultAppearance.theme,
      // Builds before the light theme saved the dark's name as `theme`.
      darkTheme: isDark(darkTheme)
        ? darkTheme
        : isDark(theme)
          ? theme
          : defaultAppearance.darkTheme,
      motion: isMotion(motion) ? motion : defaultAppearance.motion,
    }),
  });
};

export const serializeAppearance = (appearance: Appearance): string =>
  JSON.stringify({
    theme: appearance.theme,
    darkTheme: appearance.darkTheme,
    motion: appearance.motion,
  });

/** Where the choices are kept. `read` is synchronous so the first paint has the saved theme. */
export interface AppearanceStore {
  readonly read: () => string | null;
  readonly write: (text: string) => Promise<void>;
}

export const loadAppearance = (store: AppearanceStore): Appearance => {
  try {
    return parseAppearance(store.read());
  } catch {
    return defaultAppearance;
  }
};

export const saveAppearance = (store: AppearanceStore, appearance: Appearance): Promise<void> =>
  store.write(serializeAppearance(appearance));

/** Whether motion is reduced: the preference, or iOS Reduce Motion when it is "system". */
export const resolveReducedMotion = (
  motion: MotionPreference,
  systemReduceMotion: boolean
): boolean => (motion === "system" ? systemReduceMotion : motion === "reduced");

/** The change a development link asks for: `…/theme/light`, `…/theme/moonlit` (that dark, held). */
export const devAppearanceLink = (url: string): Partial<Appearance> | null => {
  const [, kind, value] = /^polaris:\/\/dev\/(theme|motion)\/([a-z]+)$/.exec(url) ?? [];

  if (kind === "theme" && isSource(value)) return { theme: value };

  if (kind === "theme" && isDark(value)) return holdTheme(value);

  return kind === "motion" && isMotion(value) ? { motion: value } : null;
};
