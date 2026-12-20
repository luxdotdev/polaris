/**
 * Browser-local state for the Web App bridge: Client Settings in localStorage (appearance, views,
 * keybindings, sessions, telemetry), cached Host snapshots, clipboard, external links and AppEvents.
 */
import { DEFAULT_PRODUCT_TELEMETRY_SETTINGS, ProductTelemetrySettings } from "@polaris/protocol";
import { Option, Predicate, Schema } from "effect";
import type {
  AppEvent,
  Appearance,
  AppearancePatch,
  CachedHost,
  Result,
  SessionPrefs,
  SessionPrefsPatch,
  SettingsView,
} from "../../../desktop/src/shared/api.ts";
import { externalUrl } from "../../../desktop/src/shared/externalUrl.ts";
import { KeybindingOverrides } from "../../../desktop/src/shared/keybindingOverrides.ts";
import type { KeybindingOverridesValue } from "../../../desktop/src/shared/keybindingResolution.ts";
import { DEFAULT_SESSION_PREFS } from "../../../desktop/src/shared/sessionPrefs.ts";
import { DEFAULT_VIEWS, ViewsSetting } from "../../../desktop/src/shared/views.ts";

const SETTINGS_KEY = "polaris.web.settings.v1";

const DEFAULT_APPEARANCE: Appearance = {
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

interface StoredSettings {
  readonly appearance: Appearance;
  readonly keybindings: KeybindingOverridesValue;
  readonly views: ViewsSetting;
  readonly productTelemetry: ProductTelemetrySettings;
  readonly sessions: SessionPrefs;
  readonly welcomeSeen: boolean;
}

const defaultStored = (welcomeSeen: boolean): StoredSettings => ({
  appearance: DEFAULT_APPEARANCE,
  keybindings: {},
  views: DEFAULT_VIEWS,
  productTelemetry: DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  sessions: DEFAULT_SESSION_PREFS,
  welcomeSeen,
});

const readStored = (storage: Storage | null, welcomeSeen: boolean): StoredSettings => {
  const base = defaultStored(welcomeSeen);

  if (storage === null) return base;

  try {
    const raw = storage.getItem(SETTINGS_KEY);

    if (raw === null) return base;
    const parsed: unknown = JSON.parse(raw);

    if (!Predicate.isObject(parsed)) return base;

    const viewsOpt = Schema.decodeUnknownOption(ViewsSetting)(parsed.views);
    const keybindingsOpt = Schema.decodeUnknownOption(KeybindingOverrides)(parsed.keybindings);

    const telemetryOpt = Schema.decodeUnknownOption(ProductTelemetrySettings)(
      parsed.productTelemetry
    );

    return {
      appearance: Predicate.isObject(parsed.appearance)
        ? { ...base.appearance, ...parsed.appearance }
        : base.appearance,
      sessions: Predicate.isObject(parsed.sessions)
        ? { ...base.sessions, ...parsed.sessions }
        : base.sessions,
      welcomeSeen: Predicate.isBoolean(parsed.welcomeSeen) ? parsed.welcomeSeen : base.welcomeSeen,
      views: Option.isSome(viewsOpt) ? viewsOpt.value : base.views,
      keybindings: Option.isSome(keybindingsOpt) ? keybindingsOpt.value : base.keybindings,
      productTelemetry: Option.isSome(telemetryOpt) ? telemetryOpt.value : base.productTelemetry,
    };
  } catch {
    return base;
  }
};

export interface BrowserLocalState {
  readonly emit: (event: AppEvent) => void;
  readonly onAppEvent: (listener: (event: AppEvent) => void) => () => void;
  readonly settingsView: () => SettingsView;
  readonly patchAppearance: (patch: AppearancePatch) => void;
  readonly patchSessions: (patch: SessionPrefsPatch) => void;
  readonly setProductTelemetry: (value: ProductTelemetrySettings) => void;
  readonly setClientSetting: (key: string, value: Schema.Json) => Result<null>;
  readonly markWelcomeSeen: () => void;
  readonly getCache: () => ReadonlyArray<CachedHost>;
  readonly putCache: (host: CachedHost) => void;
  readonly openExternal: (url: string) => Result<null>;
  readonly writeClipboard: (text: string) => Promise<Result<null>>;
}

export interface BrowserLocalOptions {
  readonly storage?: Storage | null | undefined;
  readonly version: string;
  /** True by default in W1 so Desktop's macOS/SSH Welcome does not block the browser shell. */
  readonly welcomeSeen?: boolean | undefined;
}

export const createBrowserLocalState = (options: BrowserLocalOptions): BrowserLocalState => {
  const storage =
    options.storage !== undefined
      ? options.storage
      : typeof window !== "undefined"
        ? (() => {
            try {
              return window.localStorage;
            } catch {
              return null;
            }
          })()
        : null;

  let stored = readStored(storage, options.welcomeSeen ?? true);
  const cache = new Map<string, CachedHost>();
  const listeners = new Set<(event: AppEvent) => void>();

  const persist = () => {
    try {
      storage?.setItem(SETTINGS_KEY, JSON.stringify(stored));
    } catch {
      // Private browsing or full quota: keep settings in memory for this tab.
    }
  };

  const emit = (event: AppEvent) => {
    for (const listener of listeners) listener(event);
  };

  const setClientSetting = (key: string, value: Schema.Json): Result<null> => {
    if (key === "views") {
      const parsed = Schema.decodeUnknownOption(ViewsSetting)(value);

      if (Option.isNone(parsed))
        return { ok: false, error: { code: "InvalidInput", message: "Invalid views setting" } };
      stored = { ...stored, views: parsed.value };
      persist();
      emit({ kind: "views", views: stored.views });

      return { ok: true, value: null };
    }

    if (key === "keybindings") {
      const parsed = Schema.decodeUnknownOption(KeybindingOverrides)(value);

      if (Option.isNone(parsed))
        return { ok: false, error: { code: "InvalidInput", message: "Invalid keybindings" } };
      stored = { ...stored, keybindings: parsed.value };
      persist();
      emit({ kind: "keybindings", keybindings: stored.keybindings });

      return { ok: true, value: null };
    }

    return { ok: true, value: null };
  };

  return {
    emit,
    onAppEvent: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    settingsView: () => ({
      ...stored.appearance,
      keybindings: stored.keybindings,
      views: stored.views,
      productTelemetry: stored.productTelemetry,
      sessionDefaults: {},
      sessions: stored.sessions,
      version: options.version,
      developmentBuild: false,
      commandCompletion: false,
      welcomeSeen: stored.welcomeSeen,
      hosts: [],
    }),
    patchAppearance: (patch) => {
      stored = { ...stored, appearance: { ...stored.appearance, ...patch } };
      persist();
      emit({ kind: "appearance", appearance: stored.appearance });
    },
    patchSessions: (patch) => {
      stored = { ...stored, sessions: { ...stored.sessions, ...patch } };
      persist();
      emit({ kind: "sessions", sessions: stored.sessions });
    },
    setProductTelemetry: (value) => {
      stored = { ...stored, productTelemetry: value };
      persist();
      emit({ kind: "product-telemetry", productTelemetry: value });
    },
    setClientSetting,
    markWelcomeSeen: () => {
      stored = { ...stored, welcomeSeen: true };
      persist();
    },
    getCache: () => [...cache.values()],
    putCache: (host) => {
      cache.set(host.hostKey, host);
    },
    openExternal: (url) => {
      const safe = externalUrl(url);

      if (safe === null)
        return { ok: false, error: { code: "InvalidInput", message: "only web links open" } };

      if (typeof window !== "undefined") window.open(safe, "_blank", "noopener,noreferrer");

      return { ok: true, value: null };
    },
    writeClipboard: async (text) => {
      try {
        await navigator.clipboard.writeText(text);

        return { ok: true, value: null };
      } catch (error) {
        return {
          ok: false,
          error: {
            code: "ClipboardFailed",
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    },
  };
};
