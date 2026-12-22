import "../../test/dom.testing.ts";
import { TurnId } from "@polaris/protocol";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import { createStore } from "zustand/vanilla";
import { session, sessionId, turn, turnWith } from "../../store/fixtures.testing.ts";
import { asPlain, type SessionData } from "../../store/plain.ts";
import { emptySessionModel, type SessionModel } from "../../store/sessionModel.ts";
import { type AppState, initialState, sessionKey } from "../../store/store.ts";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { useOutbox } from "./outbox.ts";
import { stopOutboxRunners } from "./outboxRunner.ts";
import { readSessionUi } from "./state.ts";
import { drained } from "./drain.testing.ts";

afterEach(() => {
  cleanup();
  stopOutboxRunners();
  standInBridge(null);
});

const inState = (state: SessionData["state"]): SessionData => ({ ...asPlain(session), state });

const working: SessionModel = {
  ...emptySessionModel,
  session: inState("working"),
  turns: [{ turn, items: [], live: new Map(), subagents: [] }],
};

/** Turns `from`..`to` by session-wide index; the last one `last`. */
const turnsFrom = (from: number, to: number, last: "working" | "completed" = "completed") =>
  Array.from({ length: to - from + 1 }, (_, n) => ({
    turn: turnWith({
      id: TurnId.make(`t${from + n}`),
      index: from + n,
      status: from + n === to ? last : "completed",
    }),
    items: [],
    live: new Map(),
    subagents: [],
  }));

/** A store holding one session's feed, and the session feeds opened on it. */
const fakeConnection = (model: SessionModel) => {
  const key = sessionKey("h", sessionId);
  const store = createStore<AppState>(() => ({ ...initialState, sessions: { [key]: model } }));
  const open: Array<string> = [];

  return {
    connection: {
      store,
      openSession: (hostKey: string, id: string) => {
        open.push(`${hostKey}/${id}`);

        return () => void open.splice(open.indexOf(`${hostKey}/${id}`), 1);
      },
    },
    open,
    feed: (patch: Partial<SessionModel>) =>
      act(() =>
        store.setState((s) => ({
          sessions: { ...s.sessions, [key]: { ...s.sessions[key]!, ...patch } },
        }))
      ),
  };
};

const mount = (uiKey: string, model: SessionModel) => {
  const fake = fakeConnection(model);

  const hook = renderHook(() =>
    useOutbox({
      connection: fake.connection,
      hostKey: "h",
      uiKey,
      sessionId,
      model,
      canSteer: model.turns.at(-1)?.turn.status === "working",
    })
  );

  return { ...fake, hook };
};

const statuses = (uiKey: string) => readSessionUi(uiKey).outbox.map((e) => e.status);

test("a steer keeps the commandId it was dispatched with, which ↑ recalls it by (ENG-1136)", async () => {
  const bridge = installFakeBridge();
  const uiKey = "outbox-steer";
  const { hook } = mount(uiKey, working);

  act(() => hook.result.current.steer("use tabs"));
  await act(drained);

  const [sent] = bridge.sent("dispatch");

  expect(Predicate.isTagged(sent?.command, "Steer")).toBe(true);
  expect(readSessionUi(uiKey).outbox[0]).toMatchObject({
    status: "sent",
    commandId: sent?.commandId,
  });
});

/** A follow-up queued during the last of `turns`, sent as that Turn ends. */
const sendFollowUp = async (uiKey: string, from: number, to: number) => {
  installFakeBridge();

  const fake = mount(uiKey, { ...working, turns: turnsFrom(from, to, "working") });

  act(() => fake.hook.result.current.queue("next", []));
  fake.feed({ session: inState("idle"), turns: turnsFrom(from, to) });
  await act(drained);
  expect(statuses(uiKey)).toEqual(["sent"]);

  return fake;
};

test("10-1: a sent follow-up settles when a Snapshot carries its Turn on a shorter page", async () => {
  const uiKey = "outbox-snapshot";
  // 25 Turns loaded (0-24); a resync Snapshot carries the last 20, its own Turn 25 among them.
  const { feed } = await sendFollowUp(uiKey, 0, 24);

  feed({ turns: turnsFrom(6, 25, "working") });
  expect(statuses(uiKey)).toEqual([]);
});

test("10-1: an older page merging in doesn't settle a follow-up whose Turn hasn't started", async () => {
  const uiKey = "outbox-older";
  const { feed } = await sendFollowUp(uiKey, 5, 24);

  feed({ turns: turnsFrom(0, 24) });
  expect(statuses(uiKey)).toEqual(["sent"]);
});

test("10-1: a follow-up queued during a Turn is sent when the Turn ends, with the session not shown", async () => {
  const bridge = installFakeBridge();
  const uiKey = "outbox-unmounted";
  const { hook, feed, open } = mount(uiKey, working);

  act(() => hook.result.current.queue("next", []));
  hook.unmount();
  // The Turn ends while another session is shown.
  feed({ session: inState("idle"), turns: turnsFrom(0, 0) });
  await act(drained);

  expect(bridge.sent("dispatch").map((d) => d.command._tag)).toEqual(["SendTurn"]);
  expect(statuses(uiKey)).toEqual(["sent"]);
  // The feed stays open until the follow-up's Turn shows, then is let go.
  expect(open).toEqual([`h/${sessionId}`]);
  feed({ session: inState("working"), turns: turnsFrom(0, 1, "working") });
  expect(statuses(uiKey)).toEqual([]);
  expect(open).toEqual([]);
});
