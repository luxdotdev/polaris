/**
 * Exposure on fixtures, for screenshots: `#exposure/<scene>` renders the whole app on the view
 * with ledger selected, no Daemon involved. `e1` opens api's differing export route, `e4` holds a
 * probe running, `none` has no Services, `worker` a Service with no routes, `offline` the Host
 * away with the last scan, `unlinked` a differing route with no Vulnerability (Paper E1–E4),
 * `failed` a remembered environment whose watch fails with nothing kept.
 */
import { createRoot } from "react-dom/client";
import { createStore } from "zustand/vanilla";
import { App } from "../../../app/App.tsx";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import type { AppState, Connection } from "../../../store/store.ts";
import { VulnerabilitiesLayer } from "../../vulnerabilities/data/hooks.tsx";
import { fixtureVulnerabilitiesApi } from "../../vulnerabilities/preview/fixtureApi.ts";
import { ExposureLayer } from "../data/hooks.tsx";
import { runProbe } from "../model/probe.ts";
import { type ExposureView, updateView } from "../model/store.ts";
import { exposureAppState, HOST, SESSION } from "./appState.ts";
import { fixtureExposureApi } from "./fixtureApi.ts";
import { exportsVulnerability, LEDGER, snapshot } from "./fixtures.ts";

const at = { hostKey: HOST, workspaceId: LEDGER, sessionId: SESSION };

interface Scene {
  readonly view: Partial<ExposureView>;
  readonly empty?: boolean;
  readonly hold?: boolean;
  readonly offline?: boolean;
  readonly noSnapshot?: boolean;
  readonly fails?: boolean;
  /** A Service with a probe out, held by the fixture. */
  readonly probe?: string;
}

const SCENES = {
  e1: { view: { route: "GET /admin/exports/:id" } },
  e4: { view: { route: "GET /admin/exports/:id" }, hold: true, probe: "apps/api" },
  none: { view: {}, empty: true },
  worker: { view: { service: "apps/worker" } },
  offline: { view: { route: "GET /admin/exports/:id" }, offline: true },
  away: { view: {}, offline: true, noSnapshot: true },
  unlinked: { view: { route: "GET /v1/fx-rates" } },
  failed: { view: { environment: "staging" }, fails: true },
} satisfies Readonly<Record<string, Scene>>;

const isScene = (s: string): s is keyof typeof SCENES => Object.hasOwn(SCENES, s);

export const mountExposurePreview = (
  root: HTMLElement,
  hash: string,
  shown: Pick<AppState, "density" | "theme">
) => {
  const name = hash.replace(/^#exposure\//, "");
  const scene: Scene = isScene(name) ? SCENES[name] : SCENES.e1;
  const now = Date.now();

  const state = exposureAppState({ offline: scene.offline === true });

  const store = createStore<AppState>(() => ({
    ...state,
    // Scenes added since ENG-1540 use a synthetic Host name.
    hosts:
      scene.fails === true ? state.hosts.map((h) => ({ ...h, label: "lab-host" })) : state.hosts,
    ...shown,
  }));

  const scanned = scene.offline === true ? now - 2 * 3_600_000 : now;

  const shownSnapshot = snapshot(now, scene.empty === true ? [] : undefined, scanned);

  const baseApi = fixtureExposureApi(shownSnapshot, {
    hold: scene.hold === true,
  });

  const failing: typeof baseApi = {
    ...baseApi,
    watch: (_at, _env, on) => {
      queueMicrotask(() =>
        on.end?.({ code: "Internal", message: "Couldn’t read the staging environment" })
      );

      return () => undefined;
    },
  };

  const api =
    scene.noSnapshot === true
      ? {
          ...baseApi,
          watch: () => () => undefined,
        }
      : scene.fails === true
        ? failing
        : baseApi;

  const vulnerabilities = fixtureVulnerabilitiesApi({
    vulnerabilities: [exportsVulnerability(now)],
    sweeps: [],
  });

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: (density) => store.setState({ density }),
    setAppearance: ({ density, theme }) => store.setState({ density, theme }),
  };

  const navigation = createNavigation({ app: store, storage: null });

  navigation.actions.selectSession({ hostKey: HOST, sessionId: SESSION });
  navigation.actions.setMode("exposure");
  updateView(at, scene.view);
  const probed = shownSnapshot.services.find((s) => s.id === scene.probe);
  const epoch = state.hosts.find((h) => h.key === HOST)?.status.epoch ?? 0;

  if (probed !== undefined)
    void runProbe(
      { at, service: probed.id, environment: null, epoch },
      probed,
      () => new Promise(() => undefined)
    );

  createRoot(root).render(
    <VulnerabilitiesLayer api={vulnerabilities}>
      <ExposureLayer api={api}>
        <App
          value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
        />
      </ExposureLayer>
    </VulnerabilitiesLayer>
  );

  return connection.setDensity;
};
