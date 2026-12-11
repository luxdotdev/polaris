/** Requests' panel and sidebar while nothing is open (08-2): one view over feed and Host. */
import "../../../test/dom.testing.ts";
import "../../../app/slots.tsx";
import { RequestFile } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import type { AppState, Connection } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { fixtureAppState, HOST, host } from "../../traces/preview/appState.ts";
import { FIXTURE_SESSION } from "../../traces/preview/fixtures.ts";
import type { RequestsApi } from "../data/api.ts";
import { RequestsLayer } from "../data/hooks.tsx";
import { clearSendLogView } from "../model/sendLogView.ts";
import { clearRequestsView } from "../model/store.ts";
import { fixtureRequestsApi, type FixtureOptions } from "../preview/fixtureApi.ts";
import { RequestsMode } from "./RequestsMode.tsx";
import { SendFixtureLayers } from "./send/fixture.tsx";

const AT = { hostKey: HOST, sessionId: FIXTURE_SESSION };

beforeEach(() => void installFakeBridge());

afterEach(() => {
  cleanup();
  clearRequestsView(AT);
  clearSendLogView(AT);
  standInBridge(null);
});

const OFFLINE = { ...host, status: { ...host.status, state: "offline" as const } };

const mount = (
  options: FixtureOptions = {},
  state: AppState = fixtureAppState(),
  change: Partial<RequestsApi> = {}
) => {
  const store = createStore<AppState>(() => state);

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });
  const commands = createCommandRegistry({ platform: "mac" });

  // The shell provides this fact while Requests shows (shell/commands.ts).
  commands.provide(() => ({ keys: ["mode.requests"] }));

  navigation.actions.selectSession(AT);
  navigation.actions.setMode("requests");
  render(
    <AppProvider value={{ connection, navigation, commands }}>
      <TooltipProvider>
        <RequestsLayer api={{ ...fixtureRequestsApi(options), ...change }}>
          <SendFixtureLayers>
            <RequestsMode />
          </SendFixtureLayers>
        </RequestsLayer>
      </TooltipProvider>
    </AppProvider>
  );

  return { commands };
};

const FAILED: Partial<RequestsApi> = {
  watch: (_at, on) => {
    queueMicrotask(() => on.end?.({ code: "Internal", message: "Couldn’t read the checkout" }));

    return () => undefined;
  },
};

const SILENT: Partial<RequestsApi> = {
  watch: () => () => undefined,
  watchSendLog: () => () => undefined,
};

const panelText = () =>
  screen.getByTestId("requests-mode").querySelector(":scope > section")?.textContent ?? "";

test("a watch that failed with the Host connected says so in the panel, not 'No request open'", async () => {
  mount({}, fixtureAppState(), FAILED);

  await waitFor(() => expect(panelText()).toContain("Couldn’t read the checkout"));
  expect(screen.queryByText("No request open")).toBeNull();
});

test("an empty checkout read before the Host went away doesn't offer to ask an agent", async () => {
  mount({ files: [] }, fixtureAppState(OFFLINE));

  await screen.findByTestId("requests-host-offline");
  expect(screen.queryByTestId("requests-ask-agent")).toBeNull();
});

test(".http files with no request Polaris can read never say 'Pick a request'", async () => {
  const broken = new RequestFile({
    path: "http/broken.http",
    requests: [],
    parseErrors: [{ line: 1, message: "No request line" }],
  });

  mount({ files: [broken] });

  await waitFor(() => expect(screen.queryByTestId("requests-none-open")).not.toBeNull());
  expect(panelText()).not.toContain("Pick a request");
});

test("while the checkout is read, the sidebar says so instead of staying blank", async () => {
  mount({}, fixtureAppState(), SILENT);

  await screen.findByTestId("requests-sidebar");
  expect(screen.getByTestId("requests-sidebar-body").textContent).not.toBe("");

  fireEvent.click(screen.getByRole("radio", { name: /Send log/ }));
  expect(screen.getByTestId("requests-sidebar-body").textContent).not.toBe("");
});

test("with the Host away, the send log says why it has nothing rather than staying blank", async () => {
  mount({}, fixtureAppState(OFFLINE), SILENT);

  fireEvent.click(await screen.findByRole("radio", { name: /Send log/ }));
  expect(screen.getByTestId("requests-sidebar-body").textContent).toContain("offline");
});

test("a Request open while the Host is away can't be sent, by its button or ⌘↵", async () => {
  const { commands } = mount({}, fixtureAppState(OFFLINE));

  const send = await screen.findByTestId<HTMLButtonElement>("requests-send");

  expect(send.disabled).toBe(true);
  expect(commands.enabled("requests.send")).toBe(false);
});

test("a Request open on a connected Host sends by ⌘↵", async () => {
  const { commands } = mount({});

  await waitFor(() =>
    expect(screen.getByTestId<HTMLButtonElement>("requests-send").disabled).toBe(false)
  );
  expect(commands.enabled("requests.send")).toBe(true);
});
