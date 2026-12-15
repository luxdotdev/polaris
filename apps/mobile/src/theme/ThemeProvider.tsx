/**
 * The app's theme and motion: read from the store before the first render (no theme flash), kept
 * on change, and iOS's appearance and Reduce Motion followed live for the "system" choices.
 */
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { AccessibilityInfo, Appearance as SystemAppearance, useColorScheme } from "react-native";
import {
  type Appearance,
  type AppearanceStore,
  type DarkTheme,
  defaultAppearance,
  holdTheme,
  loadAppearance,
  type MobileColours,
  type MotionPreference,
  resolveReducedMotion,
  resolveTheme,
  saveAppearance,
  type ThemeName,
  type ThemeSource,
  themes,
} from "./appearance.ts";
import { useDevAppearanceLinks } from "./devLinks.ts";
import { fileAppearanceStore } from "./store.ts";

interface ThemeContext {
  readonly appearance: Appearance;
  readonly name: ThemeName;
  readonly reducedMotion: boolean;
  readonly update: (change: Partial<Appearance>) => void;
}

const Context = createContext<ThemeContext>({
  appearance: defaultAppearance,
  name: defaultAppearance.darkTheme,
  reducedMotion: false,
  update: () => undefined,
});

/** iOS Reduce Motion, with its change listener. */
const useSystemReduceMotion = (): boolean => {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    let live = true;

    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (live) setEnabled(value);
    });
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setEnabled);

    return () => {
      live = false;
      subscription.remove();
    };
  }, []);

  return enabled;
};

export const ThemeProvider = ({
  children,
  store = fileAppearanceStore,
}: {
  readonly children: ReactNode;
  readonly store?: AppearanceStore;
}) => {
  const [appearance, setAppearance] = useState(() => loadAppearance(store));
  const systemReduceMotion = useSystemReduceMotion();

  const update = useCallback(
    (change: Partial<Appearance>) =>
      setAppearance((current) => {
        const next = { ...current, ...change };

        // Best effort: the choice holds for this launch either way.
        void saveAppearance(store, next).catch(() => undefined);

        return next;
      }),
    [store]
  );

  useDevAppearanceLinks(update);

  // A held theme overrides iOS's for this app, so native chrome (tabs, headers, keyboards) matches.
  useEffect(() => {
    SystemAppearance.setColorScheme(
      appearance.theme === "system" ? "unspecified" : appearance.theme
    );
  }, [appearance.theme]);

  const system = useColorScheme();

  const value = useMemo<ThemeContext>(
    () => ({
      appearance,
      name: resolveTheme(appearance, system),
      reducedMotion: resolveReducedMotion(appearance.motion, systemReduceMotion),
      update,
    }),
    [appearance, system, systemReduceMotion, update]
  );

  return <Context.Provider value={value}>{children}</Context.Provider>;
};

export interface Theme {
  /** The palette on screen. */
  readonly name: ThemeName;
  readonly scheme: "light" | "dark";
  readonly colours: MobileColours;
  /** Settings' choice: System, Light or Dark. */
  readonly source: ThemeSource;
  readonly darkTheme: DarkTheme;
  readonly setSource: (source: ThemeSource) => void;
  /** Chooses the dark (Midnight or Moonlit); it shows whenever the theme resolves to dark. */
  readonly setDarkTheme: (darkTheme: DarkTheme) => void;
  /** Holds one palette whatever iOS's appearance (galleries and development links). */
  readonly setTheme: (name: ThemeName) => void;
}

export const useTheme = (): Theme => {
  const { appearance, name, update } = useContext(Context);

  return {
    name,
    scheme: name === "light" ? "light" : "dark",
    colours: themes[name],
    source: appearance.theme,
    darkTheme: appearance.darkTheme,
    setSource: (theme) => update({ theme }),
    setDarkTheme: (darkTheme) => update({ darkTheme }),
    setTheme: (theme) => update(holdTheme(theme)),
  };
};

export interface MotionSetting {
  readonly motion: MotionPreference;
  readonly setMotion: (motion: MotionPreference) => void;
}

export const useMotionPreference = (): MotionSetting => {
  const { appearance, update } = useContext(Context);

  return { motion: appearance.motion, setMotion: (motion) => update({ motion }) };
};

/** True when the preference is "reduced", or "system" with iOS Reduce Motion on. */
export const useReducedMotion = (): boolean => useContext(Context).reducedMotion;
