/** The waterfall beside the span panel at a pane's width, for `traces.fit.smoke.testing.ts`. */
import "../../../styles.css";
import { TooltipProvider } from "@polaris/ui";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import type { AppState, Connection } from "../../../store/store.ts";
import { DataLayer } from "../../data/data/hooks.tsx";
import { fixtureDataApi } from "../../data/preview/fixtureApi.ts";
import { TracesLayer } from "../data/hooks.tsx";
import { ProfilesLayer } from "../data/profiles.tsx";
import { fixtureAppState, HOST } from "../preview/appState.ts";
import { fixtureTracesApi } from "../preview/fixtureApi.ts";
import { FIXTURE_CHECKOUT, FIXTURE_SESSION } from "../preview/fixtures.ts";
import { openViewSpan, viewProfilesApi } from "../preview/views.ts";
import { useTracesSelection } from "../model/store.ts";
import { SpanPanel } from "./SpanPanel.tsx";
import { TraceMain } from "./TraceMain.tsx";
import { NoTraceView } from "./workbench.ts";

const query = new URLSearchParams(location.search);

const root = document.documentElement;

root.dataset["theme"] = query.get("theme") ?? "dark";

root.dataset["themeDark"] = "moonlit";

root.dataset["density"] = query.get("density") ?? "calm";

root.dataset["platform"] = "darwin";

const at = { hostKey: HOST, sessionId: FIXTURE_SESSION };

const store = createStore<AppState>(() => fixtureAppState());

const connection: Connection = {
  store,
  openSession: () => () => undefined,
  setDensity: () => undefined,
  setAppearance: () => undefined,
};

const navigation = createNavigation({ app: store, storage: null });

navigation.actions.selectSession(at);

// ledger-api's Profile open over the overdue run, its span selected: the "Open profile range" pill.
openViewSpan(at, "profile");

const Pane = () => {
  const slot = {
    at,
    hostKey: HOST,
    workspaceId: FIXTURE_CHECKOUT.workspaceId,
    ...useTracesSelection(at),
  };

  return (
    <div className="bg-panel flex h-[420px]" style={{ width: Number(query.get("width")) }}>
      <div className="flex min-w-0 flex-1 flex-col">
        <TraceMain {...slot} none={NoTraceView.NotOpen()} />
      </div>
      <SpanPanel {...slot} />
    </div>
  );
};

createRoot(document.getElementById("root")!).render(
  <AppProvider
    value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
  >
    <TooltipProvider>
      <DataLayer api={fixtureDataApi()}>
        <TracesLayer api={fixtureTracesApi("traces")}>
          <ProfilesLayer api={viewProfilesApi("profile")}>
            <Pane />
          </ProfilesLayer>
        </TracesLayer>
      </DataLayer>
    </TooltipProvider>
  </AppProvider>
);
