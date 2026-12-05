import { describe, expect, test } from "bun:test";
import { DomainEvent, TurnId } from "@polaris/protocol";
import { foldSession, type SessionRecord, workingTurn } from "../store/model.ts";
import { INTERRUPT_UNCONFIRMED } from "./session.interrupt.ts";
import {
  initialSnapshot,
  type ModelOptions,
  type ModelSnapshot,
  type Step,
  stepModel,
} from "./session.testing.ts";
import { decideSession, type SessionInput } from "./session.ts";

const claude: ModelOptions = { harness: "claude", liveCoAttach: false, switchModel: false };

const REQUESTED = "2026-01-01T00:00:10.000Z";

const LATER = "2026-01-01T00:00:15.000Z";

const run = (steps: ReadonlyArray<Step["type"]>): ModelSnapshot => {
  let snapshot = initialSnapshot();

  for (const type of steps) {
    const { next, rejection } = stepModel(snapshot, { type }, claude);

    if (rejection !== null) throw new Error(`${type}: ${rejection}`);
    snapshot = next;
  }

  return snapshot;
};

const record = (steps: ReadonlyArray<Step["type"]>) => run(steps).machine.context.record!;

/** One input decided against `before`, and the record its events fold to. */
const step = (before: SessionRecord, input: SessionInput) => {
  const decision = decideSession(before, input);

  return {
    ...decision,
    after: foldSession(before.session.id, before, decision.events, LATER)!,
    tags: decision.events.map((e) => e._tag),
  };
};

const interrupted = (steps: ReadonlyArray<Step["type"]>) =>
  step(record(steps), { type: "turn.interrupt", at: REQUESTED }).after;

const expire = (before: SessionRecord, turnId = workingTurn(before)!.id) =>
  step(before, { type: "turn.interruptExpired", turnId, at: LATER });

describe("Stop in the session machine", () => {
  test("an Interrupt records when it was asked, on the Turn in flight", () => {
    const working = record(["start"]);
    const asked = step(working, { type: "turn.interrupt", at: REQUESTED });

    expect(asked.rejection).toBeNull();
    expect(asked.events).toEqual([
      DomainEvent.cases.InterruptRequested.make({
        sessionId: working.session.id,
        turnId: working.turns[0]!.id,
        requestedAt: REQUESTED,
      }),
    ]);
    expect(asked.after.turns[0]).toMatchObject({
      status: "working",
      interruptRequestedAt: REQUESTED,
    });
    expect(asked.after.session.state).toBe("working");
  });

  test("a second Interrupt while one is pending is accepted and keeps the first time", () => {
    const again = step(interrupted(["start"]), { type: "turn.interrupt", at: LATER });

    expect(again.rejection).toBeNull();
    expect(again.events).toEqual([]);
    expect(again.after.turns[0]?.interruptRequestedAt).toBe(REQUESTED);
  });

  test("with no Turn in flight an Interrupt is refused and records nothing", () => {
    const idle = step(record(["start", "complete"]), { type: "turn.interrupt", at: REQUESTED });

    expect(idle.rejection).toBe("there is no Turn in flight");
    expect(idle.events).toEqual([]);
  });

  test("the Harness's end of the Turn keeps the request time beside the end time", () => {
    const pending = interrupted(["start"]);

    const ended = step(pending, {
      type: "harness.turnEnded",
      turnId: pending.turns[0]!.id,
      status: "interrupted",
      error: null,
      checkpoint: null,
      at: LATER,
    });

    expect(ended.after.turns[0]).toMatchObject({
      status: "interrupted",
      interruptRequestedAt: REQUESTED,
      endedAt: LATER,
    });
    expect(ended.after.session.state).toBe("idle");
    expect(ended.effects).not.toContain("stopHarness");
  });

  test("past the grace the Turn ends Interrupted, its approval goes and the Harness is closed", () => {
    const expired = expire(interrupted(["start", "requestApproval"]));

    expect(expired.tags).toEqual(["ApprovalWithdrawn", "TurnEnded", "SessionStateChanged"]);
    expect(expired.events[0]).toMatchObject({ withdrawnBy: "daemon" });
    expect(expired.events[2]).toMatchObject({ state: "dormant", reason: INTERRUPT_UNCONFIRMED });
    expect(expired.after.turns[0]).toMatchObject({
      status: "interrupted",
      interruptRequestedAt: REQUESTED,
      endedAt: LATER,
    });
    expect(expired.after.pending.size).toBe(0);
    expect(expired.effects).toEqual(["stopHarness"]);
  });

  test("the grace ends nothing the user didn't stop: no request, another Turn, a Turn that ended", () => {
    const working = record(["start"]);
    const pending = interrupted(["start"]);
    const next = interrupted(["start", "complete", "send"]);

    const cases = [
      expire(working),
      expire(pending, TurnId.make("another")),
      expire(next, next.turns[0]!.id),
      expire(record(["start", "complete"]), working.turns[0]!.id),
    ];

    for (const late of cases) {
      expect(late.events).toEqual([]);
      expect(late.effects).toEqual([]);
    }
  });

  test("an Archived session records the Turn's end and stays Archived", () => {
    const pending = interrupted(["start"]);

    const archived = foldSession(
      pending.session.id,
      pending,
      [
        DomainEvent.cases.SessionStateChanged.make({
          sessionId: pending.session.id,
          state: "archived",
          reason: null,
        }),
      ],
      LATER
    )!;

    const expired = expire(archived);

    expect(expired.tags).toEqual(["TurnEnded"]);
    expect(expired.after.session.state).toBe("archived");
    expect(expired.effects).toEqual(["stopHarness"]);
  });

  test("Continue resumes the Turn with no Stop pending", () => {
    const stopped = expire(interrupted(["start"])).after;
    const continued = step(stopped, { type: "turn.continue" });

    expect(continued.rejection).toBeNull();
    expect(continued.after.turns[0]).toMatchObject({
      status: "working",
      interruptRequestedAt: null,
      endedAt: null,
    });
    // Its new Stop gets its own grace: the old request must not count as pending.
    expect(expire(continued.after).events).toEqual([]);
  });

  test("the model's unconfirmed interrupt leaves no Harness and a Turn to continue", () => {
    const stopped = run(["start", "interruptUnconfirmed"]);

    expect(stopped.live).toBe(false);
    expect(stopped.machine.context.record?.session.state).toBe("dormant");
    expect(stepModel(stopped, { type: "continue" }, claude).rejection).toBeNull();
  });
});
