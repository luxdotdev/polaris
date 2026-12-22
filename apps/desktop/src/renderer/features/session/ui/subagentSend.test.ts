import { SessionId, TurnId } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { afterEach, describe, expect, test } from "bun:test";
import { Predicate } from "effect";
import { createStore } from "zustand/vanilla";
import { Commands } from "../../../commands.ts";
import { turnWith } from "../../../store/fixtures.testing.ts";
import { emptySessionModel, type TurnView } from "../../../store/sessionModel.ts";
import { type AppState, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { Outgoing } from "../model/outbox.ts";
import { holdOutbox, stopOutboxRunners } from "../outboxRunner.ts";
import { patchSessionUi, readSessionUi, type StagedAttachment } from "../state.ts";
import {
  retrySteer,
  STEER_CHECKING,
  type SteerAt,
  SteerRetry,
  steerRetryOf,
  subagentSendMode,
} from "./subagentSend.ts";
import { drained } from "../drain.testing.ts";

afterEach(() => {
  stopOutboxRunners();
  standInBridge(null);
});

const DOMAINS = {
  away: [null, "Reconnecting to Devbox"],
  working: [false, true],
  steer: ["yes", "no", "checking"],
  turnRunning: [false, true],
} as const;

describe("a failed steer's button, over every input of the composer's mode", () => {
  test("it steers again exactly when the composer would steer", () => {
    forEveryCombination(DOMAINS, (input) => {
      const retry = steerRetryOf(subagentSendMode(input));

      expect(Predicate.isTagged(retry, "Steer")).toBe(subagentSendMode(input).kind === "steer");
    });
  });

  test("it waits, saying why, while the gate is shut or the Harness hasn't said whether it steers", () => {
    forEveryCombination(DOMAINS, (input) => {
      const retry = steerRetryOf(subagentSendMode(input));

      const why =
        input.away ?? (input.working && input.steer === "checking" ? STEER_CHECKING : null);

      expect(Predicate.isTagged(retry, "Wait") ? retry.reason : null).toBe(why);
    });
  });

  test("otherwise it goes as the next Turn: never Retry on a Turn that can't take the steer", () => {
    forEveryCombination(DOMAINS, (input) => {
      const retry = steerRetryOf(subagentSendMode(input));
      const kind = subagentSendMode(input).kind;

      expect(Predicate.isTagged(retry, "AsTurn")).toBe(kind === "send" || kind === "queue");
    });
  });
});

const session = SessionId.make("s-neon");

let trial = 0;

const turns = (status: "working" | "completed"): ReadonlyArray<TurnView> => [
  {
    turn: turnWith({ id: TurnId.make("c0"), index: 0, status }),
    items: [],
    live: new Map(),
    subagents: [],
  },
];

const failed = (id: string): Outgoing<StagedAttachment> => ({
  id,
  kind: "steer",
  text: "Skip the lexer",
  attachments: [],
  turnId: "c0",
  baseline: 0,
  status: "failed",
  error: "The Harness was busy",
});

/** A Subagent's session with one failed steer, its feed counted open and shut. */
const setup = (status: "working" | "completed") => {
  trial += 1;
  const hostKey = `send-host-${trial}`;
  const key = `send-ui-${trial}`;
  const store = createStore<AppState>(() => initialState);
  let feeds = 0;

  store.setState({
    sessions: {
      [sessionKey(hostKey, session)]: { ...emptySessionModel, turns: turns(status) },
    },
  });

  const connection = {
    store,
    openSession: () => {
      feeds += 1;

      return () => void (feeds -= 1);
    },
  };

  patchSessionUi(key, () => ({ outbox: [failed("f1")] }));
  const at: SteerAt = { connection, hostKey, key, session };

  return { at, key, feeds: () => feeds };
};

const settle = () => drained();

describe("retrying a failed steer", () => {
  test("the gate is read once per click, before the row is claimed, so a claimed row is always sent", async () => {
    const bridge = installFakeBridge();

    bridge.answerOk("dispatch", { sequence: null });
    const { at, key } = setup("working");
    let reads = 0;

    // Open at the click, shut a moment later: a second read would strand the claimed row.
    const sent = retrySteer(at, {
      retry: SteerRetry.Steer(),
      id: "f1",
      text: "Skip the lexer",
      turns: turns("working"),
      still: () => ++reads === 1,
    });

    await settle();

    expect(sent).toBe(true);
    expect(bridge.sent("dispatch").map((d) => d.command)).toEqual([
      Commands.Steer({ sessionId: session, text: "Skip the lexer" }),
    ]);
    expect(readSessionUi(key).outbox.map((e) => e.status)).toEqual(["sent"]);
  });

  test("Send as next turn, answered after its view went, lets the session's feed go", async () => {
    const bridge = installFakeBridge();
    let land: () => void = () => undefined;

    bridge.answer(
      "dispatch",
      () =>
        new Promise((resolve) => {
          land = () => resolve({ ok: true, value: { sequence: null } });
        })
    );

    const { at, key, feeds } = setup("completed");
    const release = holdOutbox(at.connection, at.hostKey, key, session);

    retrySteer(at, {
      retry: SteerRetry.AsTurn(),
      id: "f1",
      text: "Skip the lexer",
      turns: turns("completed"),
      still: () => true,
    });
    release();

    expect(feeds()).toBe(1);
    land();
    await settle();

    expect(readSessionUi(key).outbox).toEqual([]);
    expect(feeds()).toBe(0);
  });

  test("Wait sends nothing and leaves the row failed", async () => {
    const bridge = installFakeBridge();

    bridge.answerOk("dispatch", { sequence: null });
    const { at, key } = setup("working");

    const retryAs = (retry: SteerRetry) =>
      retrySteer(at, {
        retry,
        id: "f1",
        text: "Skip the lexer",
        turns: turns("working"),
        still: () => true,
      });

    expect(retryAs(SteerRetry.Wait({ reason: STEER_CHECKING }))).toBe(false);
    expect(bridge.sent("dispatch")).toEqual([]);
    expect(readSessionUi(key).outbox.map((e) => e.status)).toEqual(["failed"]);

    // The same row, once it may steer, sends at once.
    expect(retryAs(SteerRetry.Steer())).toBe(true);
    expect(bridge.sent("dispatch")).toHaveLength(1);
    await settle();
  });
});
