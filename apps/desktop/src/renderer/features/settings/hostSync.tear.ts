import "../../test/dom.testing.ts";
import { act as reactAct, cleanup, render } from "@testing-library/react";
import { createElement, type ComponentType } from "react";
import {
  DEVELOPER_MODE_CAPABILITY,
  DeveloperMode,
  ResolvedSuggestedReplyFallback,
  SuggestedReplySettings,
  type Capability,
} from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import type { HostView, Result } from "../../../shared/api.ts";
import { DEFAULT_SESSION_PREFS } from "../../../shared/sessionPrefs.ts";
import { createCommandRegistry } from "../../routes/commands.ts";
import { hostView } from "../../routes/fixtures.testing.ts";
import { createNavigation } from "../../routes/navigation.ts";
import { AppProvider } from "../../shell/hooks.ts";
import { type AppState, initialState } from "../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { ConstellationDefaultsPublisher, resetDefaultsSync } from "./defaultsSync.ts";
import { DeveloperModePublisher, resetDeveloperModeSync } from "./developerModeSync.ts";
import { IdleCompactionPublisher, resetIdleCompactionSync } from "./idleCompactionSync.ts";
import { withUserDefaults } from "./model/constellationDefaults.ts";
import { settingsStore } from "./store.ts";
import {
  resetSuggestedRepliesSync,
  SUGGESTED_REPLIES_CAPABILITY,
  SuggestedRepliesPublisher,
} from "./suggestedRepliesSync.ts";
import { resetVisualsSync, VisualsPublisher } from "./visualsSync.ts";

type SettingVal = "A" | "B";

interface InFlightRpc {
  readonly kind: "get" | "set";
  readonly deliver: () => void;
}

interface SyncApp {
  stored: SettingVal;
  user: SettingVal;
  inFlight: InFlightRpc[];
  unmount: () => void;
}

type Act = { op: "set"; value: SettingVal } | { op: "deliver"; index: number };

type Reply =
  | { kind: "set"; value: SettingVal }
  | { kind: "delivered"; rpc: "get" | "set" }
  | { kind: "stale" };

interface Snap {
  hostValue: SettingVal;
  userValue: SettingVal;
  inFlightKinds: ReadonlyArray<"get" | "set">;
}

interface SyncAdapter {
  readonly id: string;
  readonly capability: Capability;
  readonly Component: ComponentType;
  readonly applyUser: (value: SettingVal) => void;
  readonly bindBridge: (
    bridge: FakeBridge,
    app: SyncApp,
    queue: <T>(kind: "get" | "set", run: () => Result<T>) => Promise<Result<T>>
  ) => void;
  readonly reset: () => void;
}

let nextEpoch = 0;

const flushReact = async () => {
  await reactAct(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

const capableHost = (capability: Capability, epoch: number): HostView => {
  const base = hostView("studio");

  return { ...base, status: { ...base.status, capabilities: [capability], epoch } };
};

const makeSyncTest = (adapter: SyncAdapter) => {
  const syncHost = host<SyncApp, Act, Reply, Snap>({
    async open() {
      cleanup();
      adapter.reset();
      const bridge = installFakeBridge();

      const app: SyncApp = {
        stored: "A",
        user: "A",
        inFlight: [],
        unmount: () => undefined,
      };

      const queue = <T>(kind: "get" | "set", run: () => Result<T>) =>
        new Promise<Result<T>>((resolve) => {
          app.inFlight.push({
            kind,
            deliver: () => resolve(run()),
          });
        });

      adapter.bindBridge(bridge, app, queue);
      adapter.applyUser("A");

      const store = createStore<AppState>(() => ({
        ...initialState,
        hosts: [capableHost(adapter.capability, ++nextEpoch)],
      }));

      const rendered = render(
        createElement(
          AppProvider,
          {
            value: {
              connection: {
                store,
                openSession: () => () => undefined,
                setDensity: () => undefined,
                setAppearance: () => undefined,
              },
              navigation: createNavigation({ app: store, storage: null }),
              commands: createCommandRegistry({ platform: "mac" }),
            },
          },
          createElement(adapter.Component)
        )
      );

      app.unmount = rendered.unmount;
      await flushReact();

      return app;
    },
    async act(app, a) {
      if (a.op === "set") {
        app.user = a.value;
        adapter.applyUser(a.value);

        return { kind: "set", value: a.value };
      }

      const rpc = app.inFlight[a.index];

      if (rpc === undefined) return { kind: "stale" };
      app.inFlight.splice(a.index, 1);
      rpc.deliver();
      await Promise.resolve();
      await Promise.resolve();

      return { kind: "delivered", rpc: rpc.kind };
    },
    async settle() {
      await flushReact();
    },
    observe(app) {
      return {
        hostValue: app.stored,
        userValue: app.user,
        inFlightKinds: app.inFlight.map((rpc) => rpc.kind),
      };
    },
    async close(app) {
      while (app.inFlight.length > 0) {
        for (const rpc of app.inFlight.splice(0)) rpc.deliver();
        await flushReact();
      }

      reactAct(() => {
        app.unmount();
        cleanup();
      });
      standInBridge(null);
      adapter.reset();
    },
  });

  interface State {
    latestSetting: SettingVal;
  }

  return test<Act, State, { sync: typeof syncHost }>({
    id: adapter.id,
    maxSteps: 12,
    concurrency: 2,
    hosts: { sync: syncHost },
    state: () => ({ latestSetting: "A" }),
    choices(w): Choice<Act>[] {
      const out: Choice<Act>[] = [
        choice<Act>({ op: "set", value: "A" }, 2),
        choice<Act>({ op: "set", value: "B" }, 2),
      ];

      for (let index = 0; index < w.snapshots.sync.inFlightKinds.length; index++) {
        out.push(choice<Act>({ op: "deliver", index }, 3));
      }

      return out;
    },
    act(w, a) {
      w.hosts.sync.send(a);
    },
    reply(w, _sent, raw) {
      // SAFETY: the host's Reply union matches every return value of syncHost.act.
      const r = raw as Reply;

      if (r.kind === "set") w.state.latestSetting = r.value;
    },
    check(w) {
      const snap = w.snapshots.sync;

      if (snap.inFlightKinds.length === 0) {
        expect(snap.hostValue, "host-matches-latest-setting").toEqual(w.state.latestSetting);
      }
    },
  });
};

const devMode = (stored: boolean) =>
  DeveloperMode.make({
    stored,
    leases: 0,
    fromSource: false,
    effective: stored,
    polarisWorkspaceId: null,
    polarisWorkspaceSource: null,
  });

export default makeSyncTest({
  id: "settings-developer-mode-sync",
  capability: DEVELOPER_MODE_CAPABILITY,
  Component: DeveloperModePublisher,
  applyUser: (value) =>
    settingsStore.setState({
      sessions: { ...DEFAULT_SESSION_PREFS, developerMode: value === "B" },
      version: "0.9.0",
      developmentBuild: false,
    }),
  bindBridge: (bridge, app, queue) => {
    bridge.answer("developerMode.get", () =>
      queue("get", () => ({ ok: true, value: devMode(app.stored === "B") }))
    );
    bridge.answer("developerMode.set", ({ enabled }) =>
      queue("set", () => {
        app.stored = enabled ? "B" : "A";

        return { ok: true, value: devMode(enabled) };
      })
    );
  },
  reset: resetDeveloperModeSync,
});

export const suggestedRepliesSyncTest = makeSyncTest({
  id: "settings-suggested-replies-sync",
  capability: SUGGESTED_REPLIES_CAPABILITY,
  Component: SuggestedRepliesPublisher,
  applyUser: (value) =>
    settingsStore.setState({
      sessions: {
        ...DEFAULT_SESSION_PREFS,
        suggestedReplies: { enabled: value === "B", fallback: null },
      },
      version: "0.9.0",
    }),
  bindBridge: (bridge, app, queue) => {
    bridge.answer("sessions.suggestedReplies", () =>
      queue("get", () => ({
        ok: true,
        value: {
          settings: SuggestedReplySettings.make({ enabled: app.stored === "B", fallback: null }),
          resolved: ResolvedSuggestedReplyFallback.make({ choice: null, source: "auto" }),
        },
      }))
    );
    bridge.answer("sessions.setSuggestedReplies", ({ settings }) =>
      queue("set", () => {
        app.stored = settings.enabled ? "B" : "A";

        return { ok: true, value: null };
      })
    );
  },
  reset: resetSuggestedRepliesSync,
});

export const visualsSyncTest = makeSyncTest({
  id: "settings-visuals-sync",
  capability: "sessions.visuals",
  Component: VisualsPublisher,
  applyUser: (value) =>
    settingsStore.setState({
      sessions: { ...DEFAULT_SESSION_PREFS, visuals: value === "B" ? "off" : "rich" },
      version: "0.9.0",
    }),
  bindBridge: (bridge, app, queue) => {
    bridge.answer("sessions.visuals", () =>
      queue("get", () => ({ ok: true, value: { level: app.stored === "B" ? "off" : "rich" } }))
    );
    bridge.answer("sessions.setVisuals", ({ settings }) =>
      queue("set", () => {
        app.stored = settings.level === "off" ? "B" : "A";

        return { ok: true, value: null };
      })
    );
  },
  reset: resetVisualsSync,
});

const defaultsFor = (value: SettingVal) => ({
  ...DEFAULT_SESSION_PREFS.constellationDefaults,
  navigator: value === "B",
});

const EMPTY_HOST_DEFAULTS = { defaults: null, backend: null, ui: null, inspector: null } as const;

export const defaultsSyncTest = makeSyncTest({
  id: "settings-defaults-sync",
  capability: "constellation.defaults",
  Component: ConstellationDefaultsPublisher,
  applyUser: (value) =>
    settingsStore.setState({
      sessions: { ...DEFAULT_SESSION_PREFS, constellationDefaults: defaultsFor(value) },
      version: "0.9.0",
    }),
  bindBridge: (bridge, app, queue) => {
    bridge.answer("constellation.defaults.get", () =>
      queue("get", () => ({
        ok: true,
        value: { settings: withUserDefaults(EMPTY_HOST_DEFAULTS, defaultsFor(app.stored)) },
      }))
    );
    bridge.answer("constellation.defaults.set", ({ settings }) =>
      queue("set", () => {
        app.stored = settings.navigator === true ? "B" : "A";

        return { ok: true, value: { settings } };
      })
    );
  },
  reset: resetDefaultsSync,
});

export const idleCompactionSyncTest = makeSyncTest({
  id: "settings-idle-compaction-sync",
  capability: "sessions.idle-compaction",
  Component: IdleCompactionPublisher,
  applyUser: (value) =>
    settingsStore.setState({
      sessions: {
        ...DEFAULT_SESSION_PREFS,
        idleCompaction: { enabled: value === "B", minTokens: 200_000 },
      },
      version: "0.9.0",
    }),
  bindBridge: (bridge, app, queue) => {
    bridge.answer("sessions.idleCompaction", () =>
      queue("get", () => ({
        ok: true,
        value: { enabled: app.stored === "B", minTokens: 200_000 },
      }))
    );
    bridge.answer("sessions.setIdleCompaction", ({ settings }) =>
      queue("set", () => {
        app.stored = settings.enabled ? "B" : "A";

        return { ok: true, value: null };
      })
    );
  },
  reset: resetIdleCompactionSync,
});
