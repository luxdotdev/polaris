import "../../test/dom.testing.ts";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import { sessionId, turn } from "../../store/fixtures.testing.ts";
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
