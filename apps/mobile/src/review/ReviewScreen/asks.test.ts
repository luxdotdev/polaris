import { describe, expect, test } from "bun:test";
import { SessionStreamItem, TurnId, TurnItem } from "@polaris/protocol";
import { ResourceView } from "@polaris/view-state";
import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { Option } from "effect";
import { snapshot, turn } from "../../thread/daemon.testing.ts";
import { applySessionItem } from "../../thread/fold.ts";
import { type AskEvent, askMachine } from "./askMachine.ts";
import {
  type AskReply,
  askAnswerOf,
  createAsks,
  type FollowSession,
  SESSION_LOST,
} from "./asks.ts";

const at = "2026-10-29T10:00:00.000Z";

const answered = (index: number, text: string) => ({
  turn: turn(index),
  items: [TurnItem.cases.AssistantMessage.make({ id: `m-${index}`, text, startedAt: at })],
});

const EVENTS: ReadonlyArray<AskEvent> = [
  { type: "ask", question: "Is this key real?", findingId: "f-1" },
  { type: "sent", sessionId: "rs-1", turnId: "t-1" },
  { type: "refused", message: "The summary moved on" },
  { type: "answered", text: "It's a test key." },
  { type: "broke", text: "The reviewer was stopped." },
];

const walk = walkMachine(askMachine, { events: EVENTS });

describe("a question's machine (19-5)", () => {
  test("an answer or a failure is final: nothing moves a settled question", () => {
    const leaves = walk.edges.filter(
      (e) =>
        (e.state.value === "answered" || e.state.value === "failed") &&
        JSON.stringify(e.nextState.value) !== JSON.stringify(e.state.value)
    );

    expect(walk.states.some((s) => s.value === "answered")).toBe(true);
    expect(leaves).toEqual([]);
  });
});

const snapshotIn = (status: "sending" | "sent" | "answered" | "failed") => {
  const found = walk.states.find((s) => s.value === status);

  if (found === undefined) throw new Error(`no reachable ${status} question`);

  return found;
};

const reading = TurnItem.cases.ToolCall.make({
  id: "c-1",
  startedAt: at,
  name: "Read",
  kind: "read",
  title: "Read deploy/prototype.yml",
  input: {},
  output: null,
  status: "running",
});

const withTurn = applySessionItem(
  applySessionItem(null, snapshot([{ turn: turn(1, { status: "working" }) }])),
  SessionStreamItem.cases.ItemProgress.make({
    turnId: TurnId.make("t-1"),
    item: reading,
    subagentId: null,
  })
);

const SESSIONS = {
  none: null,
  loading: ResourceView.Loading(),
  readyWithTurn: ResourceView.Ready({ value: withTurn }),
  readyWithout: ResourceView.Ready({ value: applySessionItem(null, snapshot([])) }),
  empty: ResourceView.Empty(),
  failed: ResourceView.Failed({ error: SESSION_LOST, last: Option.none() }),
  away: ResourceView.Away({ connection: "reconnecting", last: Option.some(withTurn) }),
} as const;

describe("what a question shows (19-5)", () => {
  test("Away exactly when the Host took it, it has no answer, and the Host is away", () => {
    forEveryCombination(
      {
        status: ["sending", "sent", "answered", "failed"] as const,
        session: [
          "none",
          "loading",
          "readyWithTurn",
          "readyWithout",
          "empty",
          "failed",
          "away",
        ] as const,
      },
      ({ status, session }) => {
        const answer = askAnswerOf(snapshotIn(status), SESSIONS[session]);

        expect(answer.kind === "away").toBe(status === "sent" && session === "away");
        expect(answer.kind === "thinking" ? answer.step : null).toBe(
          status === "sent" && session === "readyWithTurn" ? "Read deploy/prototype.yml" : null
        );
        expect(answer.kind === "answered").toBe(status === "answered");
        expect(answer.kind === "failed").toBe(
          status === "failed" ||
            (status === "sent" && (session === "failed" || session === "empty"))
        );
      }
    );
  });
});

/** A fake reviewer session the test feeds item by item. */
const fakeSessions = () => {
  const open = new Map<string, { item: (i: SessionStreamItem) => void; end: () => void }>();

  const subscribe: FollowSession = (sessionId, on) => {
    open.set(sessionId, on);

    return () => open.delete(sessionId);
  };

  return { open, subscribe };
};

const SCOPE = { hostId: "h-1", summaryId: "rs-sum-1" };

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const asked = async (store: ReturnType<typeof createAsks>, reply: AskReply, scope = SCOPE) => {
  store.ask(scope, "f-1", "Is this key real?", () => Promise.resolve(reply));
  await settle();
};

describe("questions and the reviewer's session (19-5)", () => {
  test("an answered question stays answered when a resubscribe's snapshot no longer holds its Turn", async () => {
    const store = createAsks();
    const sessions = fakeSessions();

    await asked(store, { ok: true, sessionId: "rs-1", turnId: "t-1" });
    store.follow(SCOPE, "rs-1", sessions.subscribe);
    sessions.open.get("rs-1")?.item(snapshot([answered(1, "It's a test key.")]));
    expect(store.entries(SCOPE, "connected")[0]?.answer.kind).toBe("answered");

    store.follow(SCOPE, "rs-1", sessions.subscribe);
    sessions.open.get("rs-1")?.item(snapshot([]));
    expect(store.entries(SCOPE, "connected")[0]?.answer).toEqual({
      kind: "answered",
      text: "It's a test key.",
    });
  });

  test("a question waiting while the Host is away says so", async () => {
    const store = createAsks();

    await asked(store, { ok: true, sessionId: "rs-1", turnId: "t-1" });
    expect(store.entries(SCOPE, "reconnecting")[0]?.answer).toEqual({ kind: "away" });
  });

  test("a session feed that stops while connected fails the question instead of reading forever", async () => {
    const store = createAsks();
    const sessions = fakeSessions();

    await asked(store, { ok: true, sessionId: "rs-1", turnId: "t-1" });
    store.follow(SCOPE, "rs-1", sessions.subscribe);
    sessions.open.get("rs-1")?.end();
    expect(store.entries(SCOPE, "connected")[0]?.answer).toEqual({
      kind: "failed",
      text: SESSION_LOST,
    });
  });

  test("every session a question waits on is followed, not only the first", async () => {
    const store = createAsks();

    await asked(store, { ok: true, sessionId: "rs-1", turnId: "t-1" });
    await asked(store, { ok: true, sessionId: "rs-2", turnId: "t-4" });
    expect(store.following(SCOPE)).toEqual(["rs-1", "rs-2"]);
  });

  test("a reply that comes after the Review moved to another summary lands only on its own", async () => {
    const store = createAsks();
    const reply = Promise.withResolvers<AskReply>();
    const next = { hostId: "h-1", summaryId: "rs-sum-2" };

    store.ask(SCOPE, "f-1", "Is this key real?", () => reply.promise);
    reply.resolve({ ok: true, sessionId: "rs-1", turnId: "t-1" });
    await settle();

    expect(store.entries(next, "connected")).toEqual([]);
    expect(store.following(SCOPE)).toEqual(["rs-1"]);
  });
});
