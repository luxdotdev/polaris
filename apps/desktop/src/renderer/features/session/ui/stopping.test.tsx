import "../../../test/dom.testing.ts";
// Loaded first, as the app does: the session feature alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import {
  type Command,
  DomainEvent,
  type DomainEvent as Event,
  SessionStreamItem,
  TurnDetail,
} from "@polaris/protocol";
import { dismissToast, TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { Predicate } from "effect";
import { createStore, type StoreApi } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import {
  envelope,
  seq,
  session as sessionFixture,
  sessionId,
  turnId,
  turnWith,
} from "../../../store/fixtures.testing.ts";
import { asPlain } from "../../../store/plain.ts";
import {
  applySessionItems,
  emptySessionModel,
  type SessionModel,
} from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { standInBridge } from "../../bridge.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { uiKey } from "../state.ts";
import { SessionComposer } from "./SessionComposer.tsx";
import { drained } from "../drain.testing.ts";

afterEach(() => {
  cleanup();
  dismissToast();
  standInBridge(null);
});

const S = SessionStreamItem.cases;

const E = DomainEvent.cases;

const at = "2026-12-05T10:00:00.000Z";

const working = turnWith({ status: "working", startedAt: at });

/** The session's feed: a working Turn, then the events given, folded by the real session model. */
const feed = (...events: ReadonlyArray<Event>): SessionModel =>
  applySessionItems(emptySessionModel, [
    S.Snapshot.make({
      sequence: seq(1),
      session: sessionFixture,
      turns: [new TurnDetail({ turn: working, items: [], subagents: [] })],
      pendingApprovals: [],
    }),
    S.Synchronized.make({ sequence: seq(1) }),
    ...events.map((e, n) => S.Event.make({ envelope: envelope(n + 2, e) })),
  ]);

const requested = E.InterruptRequested.make({ sessionId, turnId, requestedAt: at });

const unconfirmed = E.InterruptUnconfirmed.make({ sessionId, turnId, at });

let hosts = 0;

const mount = (model: SessionModel) => {
  hosts += 1;
  const hostKey = `stopping-host-${hosts}`;
  const bridge: FakeBridge = installFakeBridge();

  bridge.answerOk("harness.models", {
    harness: "codex",
    models: [],
    switchesModel: true,
    backgroundsCommands: false,
    runsShellCommands: false,
    steersAttachments: false,
    stopsSubagents: true,
    access: { daybreak: "unknown", cvp: "unknown" },
    fetchedAt: at,
  });
  const view = hostView(hostKey);

  const store: StoreApi<AppState> = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...view, status: { ...view.status, capabilities: ["session.interrupt-requested"] } }],
    hostModels: {
      [hostKey]: hostModel([{ id: "w1", sessions: [{ id: "s1", state: "working" }] }]),
    },
    sessions: { [sessionKey(hostKey, sessionId)]: model },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const outbox = { steer: () => {}, queue: () => {}, retry: () => {}, edit: () => {} };

  const element = (m: SessionModel) => (
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <SessionComposer
          hostKey={hostKey}
          uiKey={uiKey(hostKey, sessionId)}
          harness="codex"
          session={{ ...asPlain(sessionFixture), state: "working" }}
          model={m}
          branch={undefined}
          outbox={outbox}
        />
      </TooltipProvider>
    </AppProvider>
  );

  const screen = render(element(model));

  return { screen, bridge, rerender: (m: SessionModel) => screen.rerender(element(m)) };
};

const settle = () => act(async () => await drained());

const interrupts = (bridge: FakeBridge): ReadonlyArray<Command> =>
  bridge
    .sent("dispatch")
    .flatMap(({ command }) => (Predicate.isTagged(command, "Interrupt") ? [command] : []));

const strip = (screen: ReturnType<typeof render>) => screen.getByTestId("notice-strip");

const stopButton = (screen: ReturnType<typeof render>) =>
  screen.queryByRole("button", { name: /Stop/ });

describe("Stopping… in the working strip (ENG-1132)", () => {
  test("pressing Stop shows Stopping… at once and takes Stop away, before any event", async () => {
    const { screen, bridge } = mount(feed());
    await settle();

    expect(strip(screen).textContent).not.toContain("Stopping…");
    fireEvent.click(stopButton(screen)!);

    expect(strip(screen).textContent).toContain("Stopping…");
    expect(stopButton(screen)).toBeNull();

    // esc while stopping doesn't ask again.
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    await settle();

    expect(interrupts(bridge)).toEqual([expect.objectContaining({ sessionId, turnId })]);
  });

  test("an InterruptRequested in the feed shows Stopping… without a press", async () => {
    const { screen } = mount(feed(requested));
    await settle();

    expect(strip(screen).textContent).toContain("Stopping…");
    expect(stopButton(screen)).toBeNull();
  });

  test("a refused Stop gives the Stop button back", async () => {
    const { screen, bridge } = mount(feed());
    bridge.refuse("dispatch", { code: "CommandRejected", message: "no Turn in flight" });
    await settle();

    fireEvent.click(stopButton(screen)!);
    await settle();

    expect(strip(screen).textContent).not.toContain("Stopping…");
    expect(stopButton(screen)).not.toBeNull();
  });

  test("a Stop that didn't take offers Force stop, which restarts the Harness once", async () => {
    const { screen, bridge } = mount(feed(requested, unconfirmed));
    await settle();

    expect(strip(screen).textContent).toContain("Codex didn't stop");
    expect(strip(screen).textContent).toContain("interrupts its other sessions");
    fireEvent.click(screen.getByTestId("force-stop"));

    expect(interrupts(bridge)).toEqual([
      expect.objectContaining({ sessionId, turnId, force: true }),
    ]);
    expect(screen.queryByTestId("force-stop")).toBeNull();
    expect(strip(screen).textContent).toContain("Stopping…");
  });

  test("Continue on the stopped Turn brings the working line back", async () => {
    const stopped = feed(requested);
    const { screen, rerender } = mount(stopped);
    await settle();
    expect(strip(screen).textContent).toContain("Stopping…");

    const interrupted = turnWith({
      status: "interrupted",
      startedAt: at,
      interruptRequestedAt: at,
    });

    const continued = applySessionItems(stopped, [
      S.Event.make({ envelope: envelope(10, E.TurnEnded.make({ turn: interrupted })) }),
      S.Event.make({ envelope: envelope(11, E.TurnStarted.make({ turn: working })) }),
    ]);

    rerender(continued);
    await settle();

    expect(strip(screen).textContent).not.toContain("Stopping…");
    expect(stopButton(screen)).not.toBeNull();
  });
});
