import "../../test/dom.testing.ts";
import { SessionId, TurnDetail, TurnId, TurnPage, TurnTrigger } from "@polaris/protocol";
import { act, cleanup, render } from "@testing-library/react";
import { walkMachine } from "@polaris/view-state/testing";
import { afterEach, expect, test } from "bun:test";
import type { EventFromLogic } from "xstate";
import { useEffect } from "react";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../routes/commands.ts";
import { createNavigation } from "../../routes/navigation.ts";
import { AppProvider, useApp } from "../../shell/hooks.ts";
import { seq, turnWith } from "../../store/fixtures.testing.ts";
import { emptySessionModel, withOlderTurns } from "../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../store/store.ts";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { olderMachine, olderPages, type OlderTurns, useOlderTurns } from "./older.ts";
import { drained } from "./drain.testing.ts";

const hostKey = "local";

const A = SessionId.make("session-a");

const B = SessionId.make("session-b");

/** A Turn the Harness started: shown first, it continues a Turn on the page before it. */
const continued = TurnTrigger.cases.BackgroundTasksReported.make({ tasks: [] });

const detail = (sessionId: SessionId, index: number, split = false) =>
  TurnDetail.make({
    turn: turnWith({
      id: TurnId.make(`${sessionId}-${index}`),
      sessionId,
      index,
      trigger: split ? continued : null,
    }),
    items: [],
    subagents: [],
  });

const page = (sessionId: SessionId, first: number, hasMore: boolean, split = false) =>
  TurnPage.make({ turns: [detail(sessionId, first, split)], sequence: seq(1), hasMore });

const modelAt = (sessionId: SessionId, first: number, split = false) =>
  withOlderTurns(emptySessionModel, page(sessionId, first, first > 0, split));

let shown: OlderTurns | null = null;

const report = (older: OlderTurns) => {
  shown = older;
};

/** The Transcript's use: one instance whose session changes in place. */
const Probe = ({ sessionId }: { readonly sessionId: SessionId }) => {
  const turns = useApp((s) => s.sessions[sessionKey(hostKey, sessionId)]?.turns ?? []);

  const older = useOlderTurns({ hostKey, sessionId, turns, enabled: true });

  useEffect(() => {
    report(older);
  });

  return null;
};

const mount = (opts: { readonly split?: boolean } = {}) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    sessions: {
      [sessionKey(hostKey, A)]: modelAt(A, 40, opts.split),
      [sessionKey(hostKey, B)]: modelAt(B, 30),
    },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const view = render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <Probe sessionId={A} />
    </AppProvider>
  );

  const show = (sessionId: SessionId) =>
    view.rerender(
      <AppProvider
        value={{
          connection,
          navigation: createNavigation({ app: store, storage: null }),
          commands: createCommandRegistry({ platform: "mac" }),
        }}
      >
        <Probe sessionId={sessionId} />
      </AppProvider>
    );

  return { store, show };
};

afterEach(() => {
  cleanup();
  standInBridge(null);
  olderPages.clear();
  shown = null;
});

test("traced: a page that failed in A leaves B's older row offered, and B still loads", async () => {
  const bridge = installFakeBridge();

  bridge.refuse("session.turns", { code: "NotConnected", message: "socket details" });
  const { store, show } = mount();

  await act(async () => shown?.load());
  expect(shown?.state).toBe("failed");

  show(B);
  expect(shown?.state).toBe("idle");

  bridge.answerOk("session.turns", page(B, 29, false));
  await act(async () => shown?.load());
  expect(bridge.sent("session.turns").map((r) => r.sessionId)).toEqual([A, B]);
  expect(store.getState().sessions[sessionKey(hostKey, B)]?.turns[0]?.turn.index).toBe(29);
});

/** A `session.turns` answer the test settles by hand, per session. */
const heldPages = () => {
  const bridge = installFakeBridge();
  const held = new Map<string, (value: TurnPage) => void>();

  bridge.answer(
    "session.turns",
    ({ sessionId }) =>
      new Promise((resolve) => held.set(sessionId, (value) => resolve({ ok: true, value })))
  );

  return { bridge, held };
};

test("A's page landing while B shows merges into A alone, and B's own paging is untouched", async () => {
  const { bridge, held } = heldPages();
  const { store, show } = mount();

  await act(async () => shown?.load());
  show(B);
  expect(shown?.state).toBe("idle");

  // B asks for its own page while A's is still out: not refused by A's.
  await act(async () => shown?.load());
  expect(bridge.sent("session.turns").map((r) => r.sessionId)).toEqual([A, B]);
  await act(async () => held.get(B)?.(page(B, 29, false)));
  expect(shown?.state).toBeNull();

  await act(async () => held.get(A)?.(page(A, 39, true)));
  expect(shown?.state).toBeNull();
  expect(store.getState().sessions[sessionKey(hostKey, A)]?.turns[0]?.turn.index).toBe(39);
});

test("a Snapshot that replaced the model while its page was out keeps the page out of it", async () => {
  const { held } = heldPages();
  const { store } = mount();
  const key = sessionKey(hostKey, A);

  await act(async () => shown?.load());
  act(() => store.setState((s) => ({ sessions: { ...s.sessions, [key]: modelAt(A, 50) } })));
  await act(async () => held.get(A)?.(page(A, 39, false)));

  expect(store.getState().sessions[key]?.turns.map((t) => t.turn.index)).toEqual([50]);
  // Nothing older was recorded for the old first index: the row is still offered.
  expect(shown?.state).toBe("idle");
});

test("a failure for a model a Snapshot replaced leaves the new model's row offered", async () => {
  const bridge = installFakeBridge();
  const held: Array<() => void> = [];

  bridge.answer(
    "session.turns",
    () =>
      new Promise((resolve) =>
        held.push(() => resolve({ ok: false, error: { code: "NotConnected", message: "x" } }))
      )
  );
  const { store } = mount();
  const key = sessionKey(hostKey, A);

  await act(async () => shown?.load());
  act(() => store.setState((s) => ({ sessions: { ...s.sessions, [key]: modelAt(A, 50) } })));
  await act(async () => held[0]?.());

  expect(shown?.state).toBe("idle");
});

test("a request that throws ends in Retry rather than loading for good", async () => {
  const bridge = installFakeBridge();

  bridge.answer("session.turns", () => Promise.reject(new Error("bridge gone")));
  mount();

  await act(async () => shown?.load());

  expect(shown?.state).toBe("failed");
});

test("a page that failed at a split Turn waits for Retry instead of asking again on its own", async () => {
  const bridge = installFakeBridge();
  let asks = 0;

  // The first ask fails; any later one stays out, so an ask on its own shows as loading.
  bridge.answer("session.turns", () =>
    ++asks === 1
      ? Promise.resolve({ ok: false, error: { code: "NotConnected", message: "socket details" } })
      : new Promise(() => undefined)
  );
  // A's first Turn continues one on the page before it: the page is asked for on its own.
  const { show } = mount({ split: true });

  await act(drained);
  expect(bridge.sent("session.turns")).toHaveLength(1);
  expect(shown?.state).toBe("failed");

  show(B);
  show(A);
  await act(drained);

  expect(bridge.sent("session.turns")).toHaveLength(1);
  expect(shown?.state).toBe("failed");

  // Retry is the user's, and it asks once.
  await act(async () => shown?.load());
  expect(bridge.sent("session.turns")).toHaveLength(2);
  expect(shown?.state).toBe("loading");
});

type OlderEvent = EventFromLogic<typeof olderMachine>;

// Two asks (40, then 39 after a Snapshot), each with every reply, so stale replies meet every state.
const EVENTS: ReadonlyArray<OlderEvent> = [40, 39].flatMap((asked): OlderEvent[] => [
  { type: "load", asked },
  { type: "auto", asked },
  { type: "loaded", asked, exhausted: null },
  { type: "loaded", asked, exhausted: asked - 1 },
  { type: "failed", asked },
]);

const walk = walkMachine(olderMachine, { events: EVENTS });

test("a page is out exactly while loading, and only its own reply ends it", () => {
  for (const s of walk.states) expect(s.context.asked !== null).toBe(s.matches("loading"));

  for (const { state, event, nextState } of walk.edges) {
    if (event.type === "load" || event.type === "auto") {
      // A second load while one is out asks for nothing; after a failure only the user asks.
      const asks = state.matches("idle") || (state.matches("failed") && event.type === "load");

      if (asks) expect(nextState.context.asked).toBe(event.asked);
      else expect(nextState).toBe(state);
      continue;
    }

    if (!state.matches("loading") || state.context.asked !== event.asked)
      expect(nextState).toBe(state);
    else expect(nextState.value).toBe(event.type === "failed" ? "failed" : "idle");
  }
});

test("where history ends is recorded only by a reply that says so, and a failure keeps it", () => {
  for (const { state, event, nextState } of walk.edges) {
    const changed = nextState.context.exhausted !== state.context.exhausted;

    expect(changed).toBe(
      event.type === "loaded" &&
        state.matches("loading") &&
        state.context.asked === event.asked &&
        event.exhausted !== null &&
        event.exhausted !== state.context.exhausted
    );
  }
});
