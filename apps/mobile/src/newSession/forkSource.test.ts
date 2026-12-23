import { describe, expect, test } from "bun:test";
import { SessionId, TurnId, TurnTrigger } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { turn } from "../thread/daemon.testing.ts";
import {
  type ForkableSession,
  forkableIn,
  forkBlocker,
  type ForkInput,
  forksToWorktree,
  forkTurnsOf,
  ForkView,
  forkViewOf,
  turnLine,
} from "./forkSource.ts";

const session = (id: string, fields: Partial<ForkableSession> = {}): ForkableSession => ({
  id: SessionId.make(id),
  workspaceId: "polaris",
  title: id,
  harness: "claude",
  state: "idle",
  turnCount: 2,
  updatedAt: "2026-12-14T09:00:00Z",
  ...fields,
});

test("only this workspace's unarchived sessions with a Turn are offered, newest first", () => {
  const listed = forkableIn(
    [
      session("older"),
      session("elsewhere", { workspaceId: "dcai" }),
      session("archived", { state: "archived" }),
      session("empty", { turnCount: 0 }),
      session("newer", { updatedAt: "2026-12-15T09:00:00Z" }),
    ],
    "polaris"
  );

  expect(listed.map((s) => String(s.id))).toEqual(["newer", "older"]);
});

const reported = TurnTrigger.cases.SubagentsReported.make({
  reports: [{ sessionId: SessionId.make("neon"), name: "neon", turnId: TurnId.make("n-1") }],
});

describe("the Turns a fork can start from", () => {
  test("latest first, a Turn Polaris began folded into the user's, which forks after it", () => {
    const turns = forkTurnsOf([
      turn(0),
      turn(1, { trigger: reported }),
      turn(2, { idleCompaction: true }),
      turn(3),
    ]);

    expect(turns.map((t) => [t.number, String(t.turnId), t.prompt])).toEqual([
      [2, "t-3", "prompt 3"],
      [1, "t-2", "prompt 0"],
    ]);
  });

  test("a Turn still working is left out, and one whose reports are still being read forks before them", () => {
    const working = { status: "working" } as const;

    expect(forkTurnsOf([turn(0), turn(1, working)]).map((t) => t.number)).toEqual([1]);
    expect(
      forkTurnsOf([turn(0), turn(1, { ...working, trigger: reported })]).map((t) =>
        String(t.turnId)
      )
    ).toEqual(["t-0"]);
  });

  test("numbered by the Host where it says, so older Turns not listed don't shift them", () => {
    expect(forkTurnsOf([turn(40, { userTurnNumber: 12 })])[0]?.number).toBe(12);
    expect(forkTurnsOf([turn(40)])[0]?.number).toBe(41);
  });
});

const [latest, earlier] = forkTurnsOf([turn(0), turn(1)]);

if (latest === undefined || earlier === undefined) throw new Error("two Turns");

const HERE = session("here");

const DOMAINS = {
  forking: [false, true],
  sessions: [[], [HERE]],
  sessionId: [null, "here", "gone"],
  turns: [
    { kind: "loading" },
    { kind: "failed", message: "This agent session isn't on the host" },
    { kind: "ready", value: [] },
    { kind: "ready", value: [latest, earlier] },
  ],
  away: [null, "studio offline"],
  picked: [null, String(earlier.turnId), "t-gone"],
} as const satisfies { readonly [K in keyof ForkInput]: ReadonlyArray<ForkInput[K]> };

describe("the picker, by card, session, Turns and Host", () => {
  test("Send opens only on a listed session with a finished Turn, the picked one while listed", () => {
    forEveryCombination(DOMAINS, (input) => {
      const view = forkViewOf(input);

      const ready =
        input.forking &&
        input.sessions.length > 0 &&
        input.sessionId === "here" &&
        input.turns.kind === "ready" &&
        input.turns.value.length > 0;

      expect(forkBlocker(view, "claude") === null).toBe(ready || !input.forking);

      if (ForkView.$is("Ready")(view))
        expect(view.turn).toBe(input.picked === earlier.turnId ? earlier : latest);
      else expect(ready).toBe(false);
    });
  });

  test("a chosen session without a Turn yet always says why", () => {
    forEveryCombination(DOMAINS, (input) => {
      const view = forkViewOf(input);

      if (!("session" in view) || ForkView.$is("Ready")(view)) return;
      const { turns, away } = input;

      const why = {
        failed: "This agent session isn't on the host",
        ready: "No finished turns",
        loading: away ?? "Loading turns…",
      };

      expect(turnLine(view)).toBe(why[turns.kind]);
    });
  });
});

test("a session on a Harness this host can't start names it", () => {
  const view = ForkView.Ready({ session: session("here", { harness: "codex" }), turn: latest });

  expect([forkBlocker(view, "claude"), forkBlocker(view, "codex")]).toEqual([
    "Codex can't start on this host",
    null,
  ]);
});

test("a fork works on its own worktree only from a checkpoint in a git repository", () => {
  const from = (checkpointed: boolean) =>
    ForkView.Ready({ session: HERE, turn: { ...latest, checkpointed } });

  expect([
    forksToWorktree(from(true), true),
    forksToWorktree(from(false), true),
    forksToWorktree(from(true), false),
  ]).toEqual([true, false, false]);
});
