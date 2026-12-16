/** Mounts the Exposure view on fixture apis inside the app's providers, for tests. */
import "../../../test/dom.testing.ts";
import "../../../app/slots.tsx";
import { TooltipProvider } from "@polaris/ui";
import { cleanup, render } from "@testing-library/react";
import { afterEach } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import type { AppState, Connection } from "../../../store/store.ts";
import { VulnerabilitiesLayer } from "../../vulnerabilities/data/hooks.tsx";
import { fixtureVulnerabilitiesApi } from "../../vulnerabilities/preview/fixtureApi.ts";
import { ExposureLayer } from "../data/hooks.tsx";
import { resetProbes } from "../model/probe.ts";
import { resetViews } from "../model/store.ts";
import { exposureAppState, HOST } from "../preview/appState.ts";
import type { FixtureApi } from "../preview/fixtureApi.ts";
import { exportsVulnerability, LEDGER } from "../preview/fixtures.ts";
import { type RequestsApi, RequestsLayer } from "../../requests/index.ts";
import { fixtureRequestsApi } from "../../requests/preview/fixtureApi.ts";
import { ExposureMode } from "./ExposureMode.tsx";

/**
 * Unmounts and clears Exposure's app-wide stores after each test; call it at each test file's top,
 * since a module's top-level hook binds only to the first file that imports it in one process.
 */
export const installExposureTeardown = () =>
  afterEach(() => {
    cleanup();
    resetViews();
    resetProbes();
  });

/** Ledger selected with no session chosen, as after picking the Workspace in its bar. */
export const mount = (
  api: FixtureApi,
  options: { readonly offline?: boolean; readonly requests?: RequestsApi } = {}
) => {
  const store = createStore<AppState>(() => exposureAppState(options));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });

  navigation.actions.selectWorkspace({ hostKey: HOST, workspaceId: LEDGER });
  navigation.actions.setMode("exposure");

  const vulnerabilities = fixtureVulnerabilitiesApi({
    vulnerabilities: [exportsVulnerability(Date.now())],
    sweeps: [],
  });

  render(
    <AppProvider
      value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
    >
      <TooltipProvider>
        <RequestsLayer api={options.requests ?? fixtureRequestsApi()}>
          <VulnerabilitiesLayer api={vulnerabilities}>
            <ExposureLayer api={api}>
              <ExposureMode />
            </ExposureLayer>
          </VulnerabilitiesLayer>
        </RequestsLayer>
      </TooltipProvider>
    </AppProvider>
  );

  return { store, navigation };
};
