import "../../../test/dom.testing.ts";
// Loaded first, as the app does: the session feature alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import type { Command, SessionState } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import { createStore, type StoreApi } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { session as sessionFixture, sessionId, turnWith } from "../../../store/fixtures.testing.ts";
import { asPlain } from "../../../store/plain.ts";
import { emptySessionModel, type SessionModel } from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { uiKey } from "../state.ts";
import { SessionComposer } from "./SessionComposer.tsx";
import { drained } from "../drain.testing.ts";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const at = "2026-12-05T10:00:00.000Z";

const working: SessionModel = {
  ...emptySessionModel,
  turns: [
    {
      turn: turnWith({ status: "working", startedAt: at }),
      items: [],
      live: new Map(),
      subagents: [],
    },
  ],
};

let hosts = 0;

const mount = (state: SessionState, harness: "codex" | "claude" = "codex") => {
  hosts += 1;
  const hostKey = `composer-keys-${hosts}`;
  const key = uiKey(hostKey, sessionId);
  const bridge: FakeBridge = installFakeBridge();

  bridge.answerOk("harness.models", {
    harness,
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
    hosts: [
      {
        ...view,
        status: { ...view.status, capabilities: ["session.steer", "harness.spinner-verbs"] },
      },
    ],
    hostModels: { [hostKey]: hostModel([{ id: "w1", sessions: [{ id: "s1", state }] }]) },
    sessions: { [sessionKey(hostKey, sessionId)]: working },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const outbox = { steer: () => {}, queue: () => {}, retry: () => {}, edit: () => {} };

  const screen = render(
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
          uiKey={key}
          harness={harness}
          session={{ ...asPlain(sessionFixture), state }}
          model={working}
          branch={undefined}
          outbox={outbox}
        />
      </TooltipProvider>
    </AppProvider>
  );

  return { screen, bridge };
};

const settle = () => act(async () => await drained());

const interrupts = (bridge: FakeBridge): ReadonlyArray<Command> =>
  bridge
    .sent("dispatch")
    .flatMap(({ command }) => (Predicate.isTagged(command, "Interrupt") ? [command] : []));

test.each([
  ["needs-you", 0],
  ["working", 1],
] as const)(
  "11-2: in a %s session, %i Stop shows and esc stops as many Turns",
  async (state, stops) => {
    const { screen, bridge } = mount(state);

    await settle();
    expect(screen.queryAllByRole("button", { name: /Stop/ })).toHaveLength(stops);

    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    await settle();

    expect(interrupts(bridge)).toHaveLength(stops);
  }
);

/** The 1 s timers running now (the working strip's clock ticks at 1 s). */
const secondTimers = () => {
  const live = new Set<unknown>();
  const { setInterval: set, clearInterval: clear } = globalThis;

  // SAFETY: the stand-ins forward every argument to the originals they wrap.
  globalThis.setInterval = ((fn: () => void, ms?: number) => {
    const id = set(fn, ms);

    if (ms === 1000) live.add(id);

    return id;
  }) as typeof setInterval;
  // SAFETY: the stand-in forwards its argument to the original it wraps.
  globalThis.clearInterval = ((id?: Parameters<typeof clearInterval>[0]) => {
    live.delete(id);
    clear(id);
  }) as typeof clearInterval;

  return {
    running: () => live.size,
    restore: () => {
      globalThis.setInterval = set;
      globalThis.clearInterval = clear;
    },
  };
};

test.each([
  ["needs-you", 0],
  ["limited", 0],
  ["working", 1],
] as const)(
  "11-2: a working Turn in a %s session runs %i strip clock, and asks verbs only with one",
  async (state, strips) => {
    const timers = secondTimers();

    try {
      const { screen, bridge } = mount(state, "claude");

      await settle();
      expect(screen.queryAllByRole("button", { name: /Stop/ })).toHaveLength(strips);
      expect(timers.running()).toBe(strips);
      expect(bridge.sent("harness.spinnerVerbs")).toHaveLength(strips);
    } finally {
      timers.restore();
    }
  }
);
