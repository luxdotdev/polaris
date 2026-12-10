import { useEffect } from "react";
/**
 * The app settings the renderer reads and changes: appearance, each Harness's
 * defaults for new sessions, and Settings → Sessions. Main owns the file; a change is shown
 * at once here, then saved, and every window hears it back as an `AppEvent`.
 */
import type { KeybindingOverridesValue } from "../../../shared/keybindingResolution.ts";
import { setKeybindingOverrides } from "../../../shared/keybindingResolution.ts";
import { Option, Predicate, Schema } from "effect";
import { KeybindingOverrides } from "../../../shared/keybindingOverrides.ts";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type {
  Appearance,
  AppearancePatch,
  PolarisApi,
  SessionDefault,
  SessionDefaults,
  SessionPrefs,
  SessionPrefsPatch,
} from "../../../shared/api.ts";
import { DEFAULT_SESSION_PREFS } from "../../../shared/sessionPrefs.ts";
import { DEFAULT_VIEWS, setViews, type ViewsSetting } from "../../../shared/views.ts";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  type ProductTelemetrySettings,
} from "@polaris/protocol";

export interface SettingsState {
  readonly keybindings: KeybindingOverridesValue;
  /** The title bar's views on this Client (Settings → Views). */
  readonly views: ViewsSetting;
  /** Settings → Product telemetry (ADR 0142): the tiers, for every Host, and the notice. */
  readonly productTelemetry: ProductTelemetrySettings;
  readonly appearance: Appearance;
  readonly sessionDefaults: Readonly<Record<string, SessionDefaults>>;
  readonly sessions: SessionPrefs;
  /** Empty until main answers. */
  readonly version: string;
  /** Polaris Dev: Developer Mode comes from its leases and the switch is locked on. */
  readonly developmentBuild: boolean;
  /** Settings → Terminal: Command Completion at Terminals' shell prompts. */
  readonly commandCompletion: boolean;
}

export const DEFAULT_APPEARANCE: Appearance = {
  theme: "system",
  darkTheme: "moonlit",
  density: "calm",
  textSize: "default",
  diffPalette: "default",
  motion: "system",
  codeFont: "sf-mono",
  codeFontSize: 13,
  wordWrap: false,
};

export const settingsStore = createStore<SettingsState>(() => ({
  keybindings: {},
  views: DEFAULT_VIEWS,
  productTelemetry: DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  appearance: DEFAULT_APPEARANCE,
  sessionDefaults: {},
  sessions: DEFAULT_SESSION_PREFS,
  version: "",
  developmentBuild: false,
  commandCompletion: true,
}));

let bridge: PolarisApi | null = null;

let keybindingsRevision = 0;

let viewsRevision = 0;

let telemetryRevision = 0;

const showViews = (views: ViewsSetting) => {
  setViews(views);
  settingsStore.setState({ views });
};

/** Loads the settings from main and keeps them current; call once per window. */
export const connectSettings = (api: PolarisApi) => {
  bridge = api;
  commandCompletionConfirmedSeq = commandCompletionWrites;
  commandCompletionConfirmed = settingsStore.getState().commandCompletion;

  const initialKeybindingsRevision = keybindingsRevision;
  const initialViewsRevision = viewsRevision;
  const initialTelemetryRevision = telemetryRevision;

  void api.request("settings.get", {}).then((result) => {
    if (!result.ok) return;
    const v = result.value;

    const keybindings =
      initialKeybindingsRevision === keybindingsRevision
        ? (v.keybindings ?? {})
        : settingsStore.getState().keybindings;

    setKeybindingOverrides(keybindings);

    if (initialViewsRevision === viewsRevision) showViews(v.views);

    if (initialTelemetryRevision === telemetryRevision)
      settingsStore.setState({ productTelemetry: v.productTelemetry });
    settingsStore.setState({
      keybindings,
      appearance: {
        theme: v.theme,
        darkTheme: v.darkTheme,
        density: v.density,
        textSize: v.textSize,
        diffPalette: v.diffPalette,
        motion: v.motion,
        codeFont: v.codeFont,
        codeFontSize: v.codeFontSize,
        wordWrap: v.wordWrap,
      },
      sessions: v.sessions,
      version: v.version,
      developmentBuild: v.developmentBuild,
    });
    confirmCommandCompletion(v.commandCompletion);
  });

  return api.onAppEvent((event) => {
    if (event.kind === "keybindings") {
      keybindingsRevision++;
      setKeybindingOverrides(event.keybindings);
      settingsStore.setState({ keybindings: event.keybindings });
    }

    if (event.kind === "views") {
      viewsRevision++;
      showViews(event.views);
    }

    if (event.kind === "product-telemetry") {
      telemetryRevision++;
      settingsStore.setState({ productTelemetry: event.productTelemetry });
    }

    if (event.kind === "appearance") settingsStore.setState({ appearance: event.appearance });

    if (event.kind === "session-defaults") {
      settingsStore.setState((state) => ({
        sessionDefaults: { ...state.sessionDefaults, [event.hostKey]: event.sessionDefaults },
      }));
    }

    if (event.kind === "sessions") settingsStore.setState({ sessions: event.sessions });

    if (
      event.kind === "client-settings-changed" &&
      event.key === COMMAND_COMPLETION_KEY &&
      Predicate.isBoolean(event.value)
    )
      confirmCommandCompletion(event.value);
  });
};

export const setKeybindings = async (value: KeybindingOverridesValue): Promise<string | null> => {
  const parsed = Schema.decodeUnknownOption(KeybindingOverrides)(value);

  if (Option.isNone(parsed)) return "Invalid keybindings.";

  if (bridge === null) return "Settings are not connected.";

  try {
    const revision = keybindingsRevision;
    const result = await bridge.request("clientSettings.set", { key: "keybindings", value });

    if (!result.ok) return result.error.message;

    if (revision === keybindingsRevision) {
      setKeybindingOverrides(value);
      settingsStore.setState({ keybindings: value });
    }

    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "Couldn’t save shortcuts.";
  }
};

const COMMAND_COMPLETION_KEY = "commandCompletionEnabled";

let commandCompletionWrites = 0;

let commandCompletionConfirmedSeq = 0;

let commandCompletionConfirmed = true;

const confirmCommandCompletion = (value: boolean) => {
  commandCompletionConfirmedSeq = commandCompletionWrites;
  commandCompletionConfirmed = value;
  settingsStore.setState({ commandCompletion: value });
};

/** Shown at once, then saved as the `commandCompletionEnabled` Client Setting; an error, or null. */
export const setCommandCompletion = async (enabled: boolean): Promise<string | null> => {
  const seq = ++commandCompletionWrites;

  settingsStore.setState({ commandCompletion: enabled });

  if (bridge === null) return "Settings are not connected.";

  const result = await bridge.request("clientSettings.set", {
    key: COMMAND_COMPLETION_KEY,
    value: enabled,
  });

  if (result.ok) {
    if (seq > commandCompletionConfirmedSeq) {
      commandCompletionConfirmedSeq = seq;
      commandCompletionConfirmed = enabled;
    }

    return null;
  }

  if (seq === commandCompletionWrites)
    settingsStore.setState({ commandCompletion: commandCompletionConfirmed });

  return result.error.message;
};

/** Shown at once, then saved as the `views` Client Setting; an error message, or null. */
export const saveViews = async (views: ViewsSetting): Promise<string | null> => {
  viewsRevision++;
  showViews(views);

  if (bridge === null) return "Settings are not connected.";
  const result = await bridge.request("clientSettings.set", { key: "views", value: views });

  return result.ok ? null : result.error.message;
};

/** Shown at once, then saved in main and pushed to each Host (`telemetry/hostSync.ts`); an error message, or null. */
export const saveProductTelemetry = async (
  change: (current: ProductTelemetrySettings) => ProductTelemetrySettings
): Promise<string | null> => {
  const value = change(settingsStore.getState().productTelemetry);

  telemetryRevision++;
  settingsStore.setState({ productTelemetry: value });

  if (bridge === null) return "Settings are not connected.";
  const result = await bridge.request("settings.setProductTelemetry", { value });

  return result.ok ? null : result.error.message;
};

export const setAppearance = (patch: AppearancePatch) => {
  settingsStore.setState((s) => ({ appearance: { ...s.appearance, ...patch } }));
  void bridge?.request("settings.setAppearance", { patch });
};

export const setSessionDefault = (
  hostKey: string,
  harness: string,
  value: SessionDefault | null
) => {
  settingsStore.setState((s) => {
    const others = Object.entries(s.sessionDefaults[hostKey] ?? {}).filter(
      ([kind]) => kind !== harness
    );

    return {
      sessionDefaults: {
        ...s.sessionDefaults,
        [hostKey]: Object.fromEntries(value === null ? others : [...others, [harness, value]]),
      },
    };
  });
  void bridge?.request("settings.setSessionDefault", { hostKey, harness, value });
};

const EMPTY_DEFAULTS: SessionDefaults = {};

export const useHostSessionDefaults = (hostKey: string | null): SessionDefaults => {
  useEffect(() => {
    if (hostKey === null) return;

    void bridge?.request("settings.getSessionDefaults", { hostKey }).then((result) => {
      if (result.ok)
        settingsStore.setState((s) => ({
          sessionDefaults: { ...s.sessionDefaults, [hostKey]: result.value },
        }));
    });
  }, [hostKey]);

  return useSettings((s) =>
    hostKey === null ? EMPTY_DEFAULTS : (s.sessionDefaults[hostKey] ?? EMPTY_DEFAULTS)
  );
};

export const setSessionPrefs = (patch: SessionPrefsPatch) => {
  settingsStore.setState((s) => ({ sessions: { ...s.sessions, ...patch } }));
  void bridge?.request("settings.setSessions", { patch });
};

export const useSettings = <A>(select: (state: SettingsState) => A): A =>
  useStore(settingsStore, select);

/**
 * What a new Agent Session of `harness` starts with, as set in Settings → Harnesses;
 * null when the user hasn't chosen (the Harness's own defaults apply).
 */
export const useSessionDefault = (harness: string, hostKey: string | null): SessionDefault | null =>
  useHostSessionDefaults(hostKey)[harness] ?? null;
