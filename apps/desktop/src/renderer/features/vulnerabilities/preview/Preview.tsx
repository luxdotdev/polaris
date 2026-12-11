/**
 * Vulnerabilities on fixtures, for screenshots: `#vulnerabilities/<scene>` renders the whole app
 * on the view with parcelbox selected and the fixture api, no Daemon involved. `v1` opens the
 * disputed Critical, `v2` the proposed dismissal, `v3` the Sweeps tab on S2, `v4` the Fixed
 * list on V-2, `v5` a Workspace with no sweeps yet (Paper V1–V5), `found` the Sweeps tab on S1,
 * whose Found list holds a pre-existing record. `books` is all checkouts with parcelbox's books
 * (ADR 0146), `removed` one removed Worktree selected, `lead` a record its Lead dismissed.
 */
import { HARNESS_CATALOGUE, SweepId, VulnerabilityId } from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import { App } from "../../../app/App.tsx";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import type { AppState, Connection } from "../../../store/store.ts";
import { createRoot } from "react-dom/client";
import type { PolarisApi, RequestInput, RequestMethod } from "../../../../shared/api.ts";
import { standInBridge } from "../../bridge.ts";
import { securityModels } from "../../session/preview/securityScene.ts";
import { VulnerabilitiesLayer } from "../data/hooks.tsx";
import { DEFAULT_FACETS } from "../model/facets.ts";
import { checkoutOf } from "../model/books.ts";
import { focusVulnerability, linkProblemStore, updateView } from "../model/store.ts";
import { booksFixture, SESSION_COOKIE_KEY } from "./books.ts";
import { HOST, vulnerabilitiesAppState } from "./appState.ts";
import { Match } from "effect";
import { fixtureVulnerabilitiesApi } from "./fixtureApi.ts";
import { importedSweeps, importedVulnerabilities, PARCELBOX } from "./records.ts";

const at = { hostKey: HOST, workspaceId: PARCELBOX };

const SCENES = {
  v1: () => updateView(at, { open: VulnerabilityId.make("V-7") }),
  v2: () => updateView(at, { open: VulnerabilityId.make("V-9") }),
  v3: () => updateView(at, { tab: "sweeps", openSweep: SweepId.make("S-2") }),
  v4: () =>
    updateView(at, {
      facets: { ...DEFAULT_FACETS, status: "fixed" },
      open: VulnerabilityId.make("V-2"),
    }),
  v5: () => undefined,
  found: () => updateView(at, { tab: "sweeps", openSweep: SweepId.make("S-1") }),
  scale: () => undefined,
  books: () => updateView(at, { open: VulnerabilityId.make("V-12") }),
  removed: () =>
    updateView(at, {
      checkout: checkoutOf(SESSION_COOKIE_KEY),
      facets: { ...DEFAULT_FACETS, status: null },
      open: VulnerabilityId.make("V-12"),
    }),
  lead: () =>
    updateView(at, {
      facets: { ...DEFAULT_FACETS, status: "dismissed" },
      open: VulnerabilityId.make("V-13"),
    }),
  missing: () => focusVulnerability(at, VulnerabilityId.make("V-404")),
  away: () => undefined,
  offline: () => updateView(at, { open: VulnerabilityId.make("V-9") }),
  stale: () =>
    linkProblemStore.setState({
      problem: {
        title: "That workspace isn’t connected",
        fact: "Mac Studio isn’t connected. Open the link again once it is.",
      },
    }),
};

/** The sweep form's Harness picker: every Harness ready, CVP and Daybreak granted (Mythos listed). */
const harnessAnswer = (method: RequestMethod, input: RequestInput<RequestMethod>) => {
  if (method === "harness.availability")
    return {
      harnesses: HARNESS_CATALOGUE.map((entry) => ({
        harness: entry.kind,
        status: "ready",
        version: entry.minVersion,
        minVersion: entry.minVersion,
        signInKind: null,
        detail: null,
        signInArgv: [...entry.setup.signInCommand],
        permissionModes: ["plan", "supervised", "auto-edits", "auto", "full-access"],
      })),
      checkedAt: "2026-12-01T00:00:00.000Z",
    };

  if (method !== "harness.models") return undefined;
  const harness = "harness" in input && input.harness === "codex" ? "codex" : "claude";

  return {
    harness,
    ...securityModels("security", harness),
    switchesModel: true,
    backgroundsCommands: true,
    fetchedAt: "",
  };
};

const harnessBridge = (): PolarisApi => ({
  ...window.polaris,
  request: (method, input) => {
    const value = harnessAnswer(method, input);

    // SAFETY: the fixture answers match the RequestOutputs of the two Harness methods.
    return (
      value === undefined
        ? window.polaris.request(method, input)
        : Promise.resolve({ ok: true, value })
    ) as never;
  },
});

const isScene = (s: string): s is keyof typeof SCENES => Object.hasOwn(SCENES, s);

export const mountVulnerabilitiesPreview = (
  root: HTMLElement,
  hash: string,
  shown: Pick<AppState, "density" | "theme">
) => {
  const scene = hash.replace(/^#vulnerabilities\//, "");
  const base = vulnerabilitiesAppState();
  const offline = scene === "away" || scene === "offline";

  const store = createStore<AppState>(() => ({
    ...base,
    // Host-away scenes use a synthetic Host name (ENG-1540).
    hosts: offline
      ? base.hosts.map((h) => ({
          ...h,
          label: "lab-host",
          status: { ...h.status, state: "offline" as const },
        }))
      : base.hosts,
    ...shown,
  }));

  const api = Match.value(scene).pipe(
    Match.when("v5", () => fixtureVulnerabilitiesApi({ vulnerabilities: [], sweeps: [] })),
    Match.when("away", () => ({
      ...fixtureVulnerabilitiesApi({ vulnerabilities: [], sweeps: [] }),
      watch: () => () => undefined,
    })),
    Match.when("scale", () =>
      fixtureVulnerabilitiesApi({
        vulnerabilities: importedVulnerabilities(Date.now(), 5000),
        sweeps: importedSweeps(Date.now(), 2000),
      })
    ),
    Match.when(
      (s) => s === "books" || s === "removed" || s === "lead",
      () => {
        const fixture = booksFixture(Date.now());

        return fixtureVulnerabilitiesApi(fixture.records, { books: fixture.books });
      }
    ),
    Match.orElse(() => fixtureVulnerabilitiesApi())
  );

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: (density) => store.setState({ density }),
    setAppearance: ({ density, theme }) => store.setState({ density, theme }),
  };

  const navigation = createNavigation({ app: store, storage: null });

  navigation.actions.selectWorkspace(at);
  navigation.actions.setMode("vulnerabilities");
  standInBridge(harnessBridge());
  (isScene(scene) ? SCENES[scene] : SCENES.v1)();

  const commands = createCommandRegistry({ platform: "mac" });

  createRoot(root).render(
    <VulnerabilitiesLayer api={api}>
      <App value={{ connection, navigation, commands }} />
    </VulnerabilitiesLayer>
  );

  return connection.setDensity;
};
