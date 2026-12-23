/** 11-4: the Intent column's placeholder and notices, rendered by SessionIntent itself. */
import "../../../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../../../app/slots.tsx";
import { SessionId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { emptySessionModel } from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { clearStarting, markStarting } from "../starting.ts";
import { SessionIntent } from "./SessionIntent.tsx";
import { withoutIdleWork } from "../idle.testing.ts";

withoutIdleWork();

afterEach(() => {
  cleanup();
  standInBridge(null);
  clearStarting();
});

const HOST = "build-box";

const fresh = SessionId.make("fresh");

const listedWith = (
  sessions: ReadonlyArray<{ readonly id: string; readonly state: "idle" | "archived" }>
) => ({
  ...hostModel([{ id: "app", sessions }]),
  synchronized: true,
});

const mount = (state: Partial<AppState>, sessionId: SessionId) => {
  installFakeBridge().answerOk("harness.models", {
    harness: "claude",
    models: [],
    switchesModel: true,
    backgroundsCommands: false,
    stopsSubagents: false,
    runsShellCommands: false,
    steersAttachments: false,
    access: { daybreak: "unknown", cvp: "unknown" },
    fetchedAt: "2026-12-04T00:00:00.000Z",
  });

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView(HOST)],
    hostModels: { [HOST]: listedWith([]) },
    ...state,
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <SessionIntent hostKey={HOST} sessionId={sessionId} />
      </TooltipProvider>
    </AppProvider>
  );

  return store;
};

const page = () => within(document.body);

test("a session its Host no longer lists says so", () => {
  mount({}, fresh);

  expect(page().getByText(`This session is no longer on ${HOST}`)).not.toBeNull();
});

test("a session this app just started loads until the Host lists it, never 'no longer on'", async () => {
  markStarting(HOST, fresh);
  const store = mount({}, fresh);

  expect(page().getByText("Loading the session…")).not.toBeNull();

  // Listed, then gone: from here on its absence means it left the Host.
  await act(async () =>
    store.setState({ hostModels: { [HOST]: listedWith([{ id: "fresh", state: "idle" }]) } })
  );
  await act(async () => store.setState({ hostModels: { [HOST]: listedWith([]) } }));
  expect(page().getByText(`This session is no longer on ${HOST}`)).not.toBeNull();
});

test("a session on a Harness this app doesn't know shows the conversation and says why it can't send", () => {
  const models = listedWith([{ id: "fresh", state: "idle" }]);
  const listed = models.sessions.get(fresh)?.session;

  if (listed === undefined) throw new Error("the fixture lists fresh");

  mount(
    {
      hostModels: { [HOST]: models },
      sessions: {
        [sessionKey(HOST, fresh)]: {
          ...emptySessionModel,
          synchronized: true,
          session: { ...listed, harness: "mystery" },
        },
      },
    },
    fresh
  );

  expect(page().getByTestId("composer-notice").textContent).toBe(
    "This app doesn't know the mystery harness, so it can't send turns to this session"
  );
  // The editor loads late, so Send is what a composer would show at once.
  expect(page().queryByRole("button", { name: /Send/ })).toBeNull();
});

test("an archived session reads: its composer and permissions ask for Unarchive", () => {
  const models = listedWith([{ id: "fresh", state: "archived" }]);
  const session = models.sessions.get(fresh)?.session;

  if (session === undefined) throw new Error("the fixture lists fresh");

  mount(
    {
      hostModels: { [HOST]: models },
      sessions: {
        [sessionKey(HOST, fresh)]: { ...emptySessionModel, synchronized: true, session },
      },
    },
    fresh
  );

  expect(document.body.textContent).toContain("Unarchive this session to send a turn");
  expect(page().getByTestId("composer-permission").hasAttribute("disabled")).toBe(true);
});
