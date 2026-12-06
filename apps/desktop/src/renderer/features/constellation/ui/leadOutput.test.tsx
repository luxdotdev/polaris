import "../../../test/dom.testing.ts";
// Loaded first, as the app does: Output alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import {
  AgentSession,
  AsideAnswerer,
  AsideEntryId,
  type Capability,
  AsideId,
  DomainEvent,
  type SessionId,
  SessionStreamItem,
  SimulatorSupport,
  SimulatorWatchItem,
} from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { envelope, seq, session as sessionFixture } from "../../../store/fixtures.testing.ts";
import { asPlain } from "../../../store/plain.ts";
import { applySessionItem, emptySessionModel } from "../../../store/sessionModel.ts";
import { type AppState, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { askFromComposer } from "../../session/aside/index.ts";
import { C1 } from "../../sessions/preview/fixtures.ts";
import type { ConstellationRecord } from "../model/types.ts";
import { emptyConstellations } from "../model/types.ts";
import { ConstellationOutput } from "./slots.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const record: ConstellationRecord = {
  ...C1,
  sequence: 0,
  proposals: [],
  handovers: [],
  digests: [],
  notifications: new Map(),
  progress: new Map(),
  messages: [],
};

const sessionId: SessionId = C1.constellation.leadSessionId;

const at = "2026-12-05T10:00:00.000Z";

let hosts = 0;

/** A Lead's Output on its Constellation tab, the default, with its feed synchronized. */
const mount = (capabilities: ReadonlyArray<Capability> = ["session.asides"]) => {
  hosts += 1;
  const hostKey = `lead-host-${hosts}`;
  const key = sessionKey(hostKey, sessionId);
  const view = hostView(hostKey, "connected");

  const bridge = installFakeBridge();

  const snapshot = SessionStreamItem.cases.Snapshot.make({
    sequence: seq(1),
    session: new AgentSession({ ...asPlain(sessionFixture), id: sessionId }),
    turns: [],
    pendingApprovals: [],
    asides: [],
  });

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...view, status: { ...view.status, capabilities: [...capabilities] } }],
    constellations: {
      [hostKey]: { ...emptyConstellations, byId: new Map([[record.constellation.id, record]]) },
    },
    sessions: { [key]: applySessionItem(emptySessionModel, snapshot) },
  }));

  const screen = render(
    <AppProvider
      value={{
        connection: {
          store,
          openSession: () => () => undefined,
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <ConstellationOutput hostKey={hostKey} sessionId={sessionId} />
      </TooltipProvider>
    </AppProvider>
  );

  const asked = SessionStreamItem.cases.Event.make({
    envelope: envelope(
      2,
      DomainEvent.cases.AsideAsked.make({
        sessionId,
        asideId: AsideId.make("a1"),
        entryId: AsideEntryId.make("e1"),
        question: "Why the retry?",
        answeredBy: AsideAnswerer.make({ harness: "claude-code", model: null }),
        askedAt: at,
      })
    ),
  });

  const deliver = () =>
    act(() =>
      store.setState((s) => ({
        ...s,
        sessions: {
          ...s.sessions,
          [key]: applySessionItem(s.sessions[key] ?? emptySessionModel, asked),
        },
      }))
    );

  return { screen, hostKey, deliver, bridge };
};

describe("a Lead's Output and its Aside", () => {
  test("/btw over the Constellation tab shows the Aside, and its question, at once", async () => {
    const { screen, hostKey, deliver } = mount();

    expect(screen.getByTestId("output-tab-constellation").getAttribute("aria-pressed")).toBe(
      "true"
    );
    await act(() =>
      askFromComposer({ hostKey, sessionId, hostLabel: hostKey }, "Why the retry?", true)
    );
    deliver();

    expect([
      screen.getAllByTestId("aside-entry").map((e) => e.textContent?.includes("Why the retry?")),
      screen.getByTestId("output-tab-constellation").getAttribute("aria-pressed"),
    ]).toEqual([[true], "false"]);
  });

  test("after the Aside, Constellation then Changes shows Changes, not the Aside again", async () => {
    const { screen, hostKey } = mount();

    await act(() =>
      askFromComposer({ hostKey, sessionId, hostLabel: hostKey }, "Why the retry?", true)
    );
    fireEvent.click(screen.getByTestId("output-tab-constellation"));
    fireEvent.click(screen.getByTestId("output-tab-changes"));

    expect([
      screen.queryByTestId("aside-output"),
      screen.getByTestId("output-tab-changes").getAttribute("aria-pressed"),
    ]).toEqual([null, "true"]);
  });
});

/** A Lead on a Mac whose Simulator probe has answered: iOS ready, no Android. */
const mountOnMac = () => {
  const mounted = mount(["session.asides", "simulator"]);

  act(() => {
    for (const feed of mounted.bridge.feeds("simulator.watch"))
      feed.listener.items([
        SimulatorWatchItem.cases.Snapshot.make({
          support: {
            ios: SimulatorSupport.cases.Ready.make({}),
            android: SimulatorSupport.cases.Unsupported.make({}),
          },
          simulators: [],
        }),
      ]);
  });

  return mounted;
};

const pressed = (screen: ReturnType<typeof mount>["screen"]) =>
  ["constellation", "logbook", "changes", "browser", "simulator", "aside"].filter(
    (id) => screen.queryByTestId(`output-tab-${id}`)?.getAttribute("aria-pressed") === "true"
  );

describe("a Lead's Output and the Simulator", () => {
  test("the Constellation tab's header offers the Simulator and Aside tabs", () => {
    const { screen } = mountOnMac();

    expect([
      screen.queryByTestId("output-tab-simulator") !== null,
      screen.queryByTestId("output-tab-aside") !== null,
    ]).toEqual([true, true]);
  });

  test.each(["constellation", "changes"])("from %s, the Simulator is the one tab on", (from) => {
    const { screen } = mountOnMac();

    fireEvent.click(screen.getByTestId(`output-tab-${from}`));
    fireEvent.click(screen.getByTestId("output-tab-simulator"));

    expect(pressed(screen)).toEqual(["simulator"]);
  });

  test("Constellation after the Simulator leaves it", () => {
    const { screen } = mountOnMac();

    fireEvent.click(screen.getByTestId("output-tab-simulator"));
    fireEvent.click(screen.getByTestId("output-tab-constellation"));

    expect(pressed(screen)).toEqual(["constellation"]);
  });
});

test("whichever tab is picked, in any order, it is the one tab on", () => {
  const { screen } = mountOnMac();
  const order = ["browser", "logbook", "aside", "simulator", "changes", "aside", "constellation"];

  const seen = order.map((id) => {
    fireEvent.click(screen.getByTestId(`output-tab-${id}`));

    return pressed(screen);
  });

  expect(seen).toEqual(order.map((id) => [id]));
});
