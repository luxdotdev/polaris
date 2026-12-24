import { describe, expect, test } from "bun:test";
import type { DomainEvent } from "@polaris/protocol";
import { Predicate } from "effect";
import { adjacencyMapToArray, getAdjacencyMap } from "xstate/graph";
import { type SessionRecord, workingTurn } from "../store/model.ts";
import {
  ALL_STEPS,
  AT,
  type ModelOptions,
  type ModelSnapshot,
  modelLogic,
  type Step,
  serialize,
} from "./session.testing.ts";
import { decideSession, type SessionInput } from "./session.ts";

const OPTIONS: ModelOptions = { harness: "codex", liveCoAttach: true, switchModel: true };

/** Every record the session model reaches. */
const reachable = (options: ModelOptions): ReadonlyArray<SessionRecord> =>
  adjacencyMapToArray(
    getAdjacencyMap<ModelSnapshot, Step, unknown>(modelLogic(options), {
      events: ALL_STEPS,
      serializeState: serialize,
    })
  ).flatMap(({ state }) => (state.machine.context.record ? [state.machine.context.record] : []));

const RECORDS = reachable(OPTIONS);

/** Every way a Turn in flight can end Failed, with or without the Harness's own Error item. */
const failures = (record: SessionRecord): ReadonlyArray<SessionInput> => {
  const turn = workingTurn(record);

  if (turn === undefined) return [];
  const ended = { type: "harness.turnEnded", turnId: turn.id, checkpoint: null, at: AT } as const;

  return [
    { ...ended, status: "failed", error: null },
    { ...ended, status: "failed", error: "model overloaded" },
    { ...ended, status: "failed", error: "model overloaded", errorRecorded: true },
    { type: "harness.exited", error: "boom", at: AT },
    { type: "harness.exited", error: "boom", errorRecorded: true, at: AT },
    { type: "session.fail", message: "could not create the Worktree", at: AT },
  ];
};

const errorItems = (events: ReadonlyArray<DomainEvent>) =>
  events.flatMap((e) =>
    Predicate.isTagged(e, "TurnItemCompleted") && Predicate.isTagged(e.item, "Error")
      ? [{ turnId: e.turnId, message: e.item.message }]
      : []
  );

const failedTurns = (events: ReadonlyArray<DomainEvent>) =>
  events.flatMap((e) =>
    Predicate.isTagged(e, "TurnEnded") && e.turn.status === "failed" ? [e.turn.id] : []
  );

const recordedByHarness = (input: SessionInput) => "errorRecorded" in input && input.errorRecorded;

describe("a Failed Turn records why (ENG-1154)", () => {
  test("every Turn ended Failed has one Error item, its own or the Daemon's", () => {
    let checked = 0;

    for (const record of RECORDS)
      for (const input of failures(record)) {
        const { events } = decideSession(record, input);
        const failed = failedTurns(events);

        if (failed.length === 0) continue;
        checked++;
        const daemon = errorItems(events);

        expect(daemon.map((item) => item.turnId)).toEqual(recordedByHarness(input) ? [] : failed);
        // Recorded before the Turn ends, while it is still the Turn in flight.
        expect(events.findIndex((e) => Predicate.isTagged(e, "TurnEnded"))).toBeGreaterThan(
          recordedByHarness(input)
            ? -1
            : events.findIndex((e) => Predicate.isTagged(e, "TurnItemCompleted"))
        );
      }

    expect(checked).toBeGreaterThan(0);
  });

  test("the item says what the Harness or Daemon said, or that the Turn failed", () => {
    const record = RECORDS.find((r) => workingTurn(r) !== undefined)!;
    const [silent, said, , crashed, , daemon] = failures(record);

    expect(
      [silent, said, crashed, daemon].map(
        (input) => errorItems(decideSession(record, input!).events)[0]?.message
      )
    ).toEqual(["The Turn failed", "model overloaded", "boom", "could not create the Worktree"]);
  });
});

describe("a Harness that crashes while Idle (ENG-1172)", () => {
  const idle = RECORDS.filter((r) => r.session.state === "idle");
  const crash = { type: "harness.exited", error: "segfault", at: AT } as const;

  test("goes Dormant with a Notice on its last Turn, which keeps its status", () => {
    expect(idle.length).toBeGreaterThan(0);

    for (const record of idle) {
      const { events, next } = decideSession(record, crash);
      const after = next.context.record!;
      const last = record.turns.at(-1);

      expect(after.session.state).toBe("dormant");
      expect(after.session.lastError).toBe(record.session.lastError);
      expect(after.turns.map((t) => t.status)).toEqual(record.turns.map((t) => t.status));
      expect(after.session.backgroundTasks).toEqual([]);
      expect(errorItems(events)).toEqual(
        last === undefined
          ? []
          : [
              {
                turnId: last.id,
                message:
                  "The agent stopped while the session was idle: segfault. Your next message starts it again.",
              },
            ]
      );
    }
  });

  test("a clean exit says nothing, and a crash with a Turn in flight still Fails", () => {
    const settled = idle.filter((r) => r.turns.length > 0)[0]!;
    const quiet = decideSession(settled, { ...crash, error: null });

    expect(errorItems(quiet.events)).toEqual([]);

    const working = RECORDS.find((r) => r.session.state === "working")!;

    expect(decideSession(working, crash).next.context.record!.session.state).toBe("failed");
  });
});
