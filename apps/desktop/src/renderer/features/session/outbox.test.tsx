import "../../test/dom.testing.ts";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import { TurnId } from "@polaris/protocol";
import { sessionId, turn, turnWith } from "../../store/fixtures.testing.ts";
import { emptySessionModel, type SessionModel } from "../../store/sessionModel.ts";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { useOutbox } from "./outbox.ts";
import { readSessionUi } from "./state.ts";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const working: SessionModel = {
  ...emptySessionModel,
  turns: [{ turn, items: [], live: new Map(), subagents: [] }],
};

test("a steer keeps the commandId it was dispatched with, which ↑ recalls it by (ENG-1136)", async () => {
  const bridge = installFakeBridge();
  const uiKey = "outbox-steer";

  const hook = renderHook(() =>
    useOutbox({ hostKey: "h", uiKey, sessionId, model: working, ready: false, canSteer: true })
  );

  act(() => hook.result.current.steer("use tabs"));
  await act(async () => Bun.sleep(5));

  const [sent] = bridge.sent("dispatch");

  expect(Predicate.isTagged(sent?.command, "Steer")).toBe(true);
  expect(readSessionUi(uiKey).outbox[0]).toMatchObject({
    status: "sent",
    commandId: sent?.commandId,
  });
});

const finished = (from: number, to: number, last: "working" | "completed" = "completed") =>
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

const withTurns = (turns: SessionModel["turns"]): SessionModel => ({ ...emptySessionModel, turns });

/** A follow-up queued on a session whose loaded Turns are `turns`, then sent as it takes a Turn. */
const sendFollowUp = async (uiKey: string, turns: SessionModel["turns"]) => {
  installFakeBridge();

  let model = withTurns(turns);

  const hook = renderHook(() =>
    useOutbox({ hostKey: "h", uiKey, sessionId, model, ready: true, canSteer: false })
  );

  act(() => hook.result.current.queue("next", []));
  await act(async () => Bun.sleep(5));
  expect(readSessionUi(uiKey).outbox[0]?.status).toBe("sent");

  return (next: SessionModel["turns"]) => {
    model = withTurns(next);
    hook.rerender();
  };
};

test("10-1: a sent follow-up settles when a Snapshot carries its Turn on a shorter page", async () => {
  const uiKey = "outbox-snapshot";
  // 25 Turns loaded (0-24); a resync Snapshot carries the last 20, its own Turn 25 among them.
  const feed = await sendFollowUp(uiKey, finished(0, 24));

  act(() => feed(finished(6, 25, "working")));
  expect(readSessionUi(uiKey).outbox).toEqual([]);
});

test("10-1: an older page merging in doesn't settle a follow-up whose Turn hasn't started", async () => {
  const uiKey = "outbox-older";
  const feed = await sendFollowUp(uiKey, finished(5, 24));

  act(() => feed(finished(0, 24)));
  expect(readSessionUi(uiKey).outbox.map((e) => e.status)).toEqual(["sent"]);
});
