/** Mounts the Vulnerabilities view on a fixture api inside the app's providers, for tests. */
import "../../../test/dom.testing.ts";
import "../../../app/slots.tsx";
import { dismissToast, TooltipProvider } from "@polaris/ui";
import { cleanup, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll } from "bun:test";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { resetLive } from "../../harness/live.ts";
import { UNKNOWN_ACCESS } from "../../harness/model/security.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import type { AppState, Connection } from "../../../store/store.ts";
import { resetRequests, VulnerabilitiesLayer } from "../data/hooks.tsx";
import { resetViews } from "../model/store.ts";
import { resetSweepStarts } from "../model/sweepStart.ts";
import { HOST, vulnerabilitiesAppState } from "../preview/appState.ts";
import type { FixtureApi } from "../preview/fixtureApi.ts";
import { PARCELBOX } from "../preview/records.ts";
import { VulnerabilitiesMode } from "./VulnerabilitiesMode.tsx";

export const AT = { hostKey: HOST, workspaceId: PARCELBOX };

const KEYS = ["offsetWidth", "offsetHeight"] as const;

/** happy-dom has no layout: lists get an 800px viewport, and each virtualised row 56px. */
function size(this: HTMLElement, key: (typeof KEYS)[number]) {
  if (key === "offsetWidth") return 480;

  return this.hasAttribute("data-index") ? 56 : 800;
}

/** Installs the fake layout for the file's tests and resets the views after each. */
export const installVulnerabilitiesLayout = () => {
  const saved = KEYS.map(
    (key) => [key, Object.getOwnPropertyDescriptor(HTMLElement.prototype, key)] as const
  );

  beforeAll(() => {
    for (const key of KEYS)
      Object.defineProperty(HTMLElement.prototype, key, {
        configurable: true,
        get(this: HTMLElement) {
          return size.call(this, key);
        },
      });
  });

  afterAll(() => {
    for (const [key, descriptor] of saved)
      if (descriptor === undefined) Reflect.deleteProperty(HTMLElement.prototype, key);
      else Object.defineProperty(HTMLElement.prototype, key, descriptor);
  });

  afterEach(() => {
    cleanup();
    resetViews();
    resetRequests();
    resetSweepStarts();
    // The form's Harness listings, and a refused start's toast, are kept app-wide.
    resetLive();
    dismissToast();
    standInBridge(null);
  });
};

export const mount = (
  api: FixtureApi,
  extra: ReactNode = null,
  state: (s: AppState) => AppState = (s) => s
) => {
  const store = createStore<AppState>(() => state(vulnerabilitiesAppState()));

  // The sweep form's Harness picker asks the Host for its Models.
  installFakeBridge().answer("harness.models", ({ harness }) => ({
    ok: true,
    value: {
      harness,
      models: [],
      switchesModel: true,
      backgroundsCommands: false,
      runsShellCommands: false,
      steersAttachments: false,
      stopsSubagents: false,
      access: UNKNOWN_ACCESS,
      fetchedAt: "2026-12-04T00:00:00.000Z",
    },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });

  navigation.actions.selectWorkspace(AT);
  navigation.actions.setMode("vulnerabilities");
  render(
    <AppProvider
      value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
    >
      <TooltipProvider>
        <VulnerabilitiesLayer api={api}>
          <VulnerabilitiesMode />
          {extra}
        </VulnerabilitiesLayer>
      </TooltipProvider>
    </AppProvider>
  );

  return { store, navigation };
};
