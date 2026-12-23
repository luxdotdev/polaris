import { describe, expect, test } from "bun:test";
import { ApprovalRequest, DomainEvent, RequestId, TurnId } from "@polaris/protocol";
import { foldSession, type SessionRecord, workingTurn } from "../store/model.ts";
import {
  forceStopFailedMessage,
  INTERRUPT_FORCED,
  INTERRUPT_UNCONFIRMED,
} from "./session.interrupt.ts";
import {
  AT,
  initialSnapshot,
  newTurn,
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

const stop = (before: SessionRecord, at = REQUESTED, force = false) =>
  step(before, { type: "turn.interrupt", force, at });

const interrupted = (steps: ReadonlyArray<Step["type"]>) => stop(record(steps)).after;

/** The grace of `before`'s pending Stop runs out; `stopped` is whether closing ends the work. */
const expire = (
  before: SessionRecord,
  turnId = workingTurn(before)!.id,
  stopped = true,
  requestedAt = workingTurn(before)?.interruptRequestedAt ?? REQUESTED
) => step(before, { type: "turn.interruptExpired", turnId, requestedAt, stopped, at: LATER });

/** A Stop whose grace ran out on a Harness that closing wouldn't stop. */
const stuck = (steps: ReadonlyArray<Step["type"]>) => {
  const pending = interrupted(steps);

  return expire(pending, pending.turns[0]!.id, false);
};

describe("Stop in the session machine", () => {
  test("an Interrupt records when it was asked, on the Turn in flight", () => {
    const working = record(["start"]);
    const asked = stop(working);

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

  test("an exact Shared Memory Approval cannot open after Stop commits", () => {
    const before = record(["start"]);

    const input: SessionInput = {
      type: "harness.approvalRequested",
      request: new ApprovalRequest({
        id: RequestId.make("shared-memory-decision-after-stop"),
        sessionId: before.session.id,
        turnId: workingTurn(before)!.id,
        kind: "question",
        title: "Review this shared memory change",
        detail: null,
        options: [],
        questions: [],
        openedAt: LATER,
      }),
    };

    expect(step(before, input).after.pending.has(input.request.id)).toBe(true);
    expect(step(stop(before).after, input).events).toEqual([]);
  });

  test("a second Interrupt while one is pending is accepted and keeps the first time", () => {
    const again = stop(interrupted(["start"]), LATER);

    expect(again.rejection).toBeNull();
    expect(again.events).toEqual([]);
    expect(again.after.turns[0]?.interruptRequestedAt).toBe(REQUESTED);
  });

  test("with no Turn in flight an Interrupt is refused and records nothing", () => {
    const idle = stop(record(["start", "complete"]));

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

  test("an unattended Stop is fenced to the exact Turn and request", () => {
    const pending = interrupted(["start", "requestApproval"]);
    const turnId = pending.turns[0]!.id;

    const input = {
      type: "turn.interruptUnattended",
      at: LATER,
      target: { turnId, requestedAt: REQUESTED, keepHarness: true },
    } as const;

    expect(
      step(pending, { ...input, target: { ...input.target, requestedAt: LATER } }).events
    ).toEqual([]);
    expect(
      step(pending, { ...input, target: { ...input.target, turnId: TurnId.make("other") } }).events
    ).toEqual([]);
    const ended = step(pending, input);
    expect(ended.after.turns[0]?.status).toBe("interrupted");
    expect(ended.events[0]).toMatchObject({ withdrawnBy: "daemon" });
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
      interruptUnconfirmedAt: null,
      endedAt: null,
    });
    // Its new Stop gets its own grace: the old request must not count as pending.
    expect(expire(continued.after).events).toEqual([]);
  });

  test("work that closing wouldn't stop keeps its Turn working and its Harness, marked unconfirmed", () => {
    const left = stuck(["start", "requestApproval"]);

    expect(left.events).toEqual([
      DomainEvent.cases.InterruptUnconfirmed.make({
        sessionId: left.after.session.id,
        turnId: left.after.turns[0]!.id,
        at: LATER,
      }),
    ]);
    expect(left.effects).toEqual([]);
    expect(left.after.session.state).toBe("needs-you");
    expect(left.after.turns[0]).toMatchObject({
      status: "working",
      interruptRequestedAt: REQUESTED,
      interruptUnconfirmedAt: LATER,
      endedAt: null,
    });
    expect(left.after.pending.size).toBe(1);
  });

  test("a Turn that didn't stop refuses the next Turn and takes no second grace", () => {
    const left = stuck(["start"]).after;

    const sent = step(left, {
      type: "turn.send",
      turn: newTurn("next", 1),
    });

    expect(sent.rejection).not.toBeNull();
    expect(sent.events).toEqual([]);
    expect(stop(left, LATER).events).toEqual([]);
    expect(expire(left, left.turns[0]!.id, false).events).toEqual([]);
  });

  test("force is refused while the Harness may still stop the Turn", () => {
    const early = stop(interrupted(["start"]), LATER, true);

    expect(early.rejection).toBe(
      "the Harness may still stop this Turn; force is for a Turn that didn't stop"
    );
    expect(stop(record(["start"]), REQUESTED, true).rejection).toBe(early.rejection);
    expect(stop(record(["start", "complete"]), REQUESTED, true).rejection).toBe(
      "there is no Turn in flight"
    );
  });

  test("a forced Stop ends the Turn that didn't stop and closes its Harness", () => {
    const left = stuck(["start", "requestApproval"]).after;

    expect(stop(left, LATER, true)).toMatchObject({ rejection: null, events: [] });
    const forced = expire(left);

    expect(forced.tags).toEqual(["ApprovalWithdrawn", "TurnEnded", "SessionStateChanged"]);
    expect(forced.events[2]).toMatchObject({ state: "dormant", reason: INTERRUPT_FORCED });
    expect(forced.after.turns[0]).toMatchObject({ status: "interrupted", endedAt: LATER });
    expect(forced.effects).toEqual(["stopHarness"]);
  });

  test("a forced Stop that couldn't restart the server leaves only an Error item on that Turn", () => {
    const left = stuck(["start", "requestApproval"]).after;
    const turnId = left.turns[0]!.id;

    const fail = (before: SessionRecord, id = turnId, requestedAt = REQUESTED) =>
      step(before, { type: "turn.forceStopFailed", turnId: id, requestedAt, at: LATER });

    const failed = fail(left);

    expect(failed.tags).toEqual(["TurnItemCompleted"]);
    expect(failed.events[0]).toMatchObject({
      turnId,
      item: { message: forceStopFailedMessage("claude") },
    });
    expect(failed.effects).toEqual([]);
    expect(failed.after.turns[0]).toMatchObject({ status: "working", endedAt: null });
    expect(failed.after.session.state).toBe(left.session.state);
    expect(failed.after.pending.size).toBe(1);
    // The Turn can still be forced: a later restart that works ends it.
    expect(expire(failed.after).after.turns[0]?.status).toBe("interrupted");

    // Nothing for another Turn, an earlier Stop, or a Stop still inside its grace.
    expect(fail(left, TurnId.make("another")).events).toEqual([]);
    expect(fail(left, turnId, LATER).events).toEqual([]);
    expect(fail(interrupted(["start"])).events).toEqual([]);
  });

  test("the Harness ending a Turn that didn't stop ends it as usual", () => {
    const left = stuck(["start"]).after;

    const ended = step(left, {
      type: "harness.turnEnded",
      turnId: left.turns[0]!.id,
      status: "interrupted",
      error: null,
      checkpoint: null,
      at: LATER,
    });

    expect(ended.after.turns[0]?.status).toBe("interrupted");
    expect(ended.after.session.state).toBe("idle");
  });

  test("an expiry for an earlier Stop of the same Turn ends nothing", () => {
    // Stop, the Harness confirms, Continue, Stop again: the first Stop's deadline is stale.
    const pending = interrupted(["start"]);

    const ended = step(pending, {
      type: "harness.turnEnded",
      turnId: pending.turns[0]!.id,
      status: "interrupted",
      error: null,
      checkpoint: null,
      at: REQUESTED,
    }).after;

    const again = stop(step(ended, { type: "turn.continue" }).after, LATER).after;
    const turnId = again.turns[0]!.id;

    expect(again.turns[0]?.interruptRequestedAt).toBe(LATER);
    expect(expire(again, turnId, true, REQUESTED).events).toEqual([]);
    expect(expire(again, turnId, true, LATER).tags).toEqual(["TurnEnded", "SessionStateChanged"]);
  });

  test("the model's unconfirmed interrupt leaves no Harness and a Turn to continue", () => {
    const stopped = run(["start", "interruptUnconfirmed"]);

    expect(stopped.live).toBe(false);
    expect(stopped.machine.context.record?.session.state).toBe("dormant");
    expect(stepModel(stopped, { type: "continue" }, claude).rejection).toBeNull();
  });

  test("the model's forced interrupt ends Dormant, forced, with a Turn to continue", () => {
    const forced = run(["start", "interruptForced"]);

    expect(forced.live).toBe(false);
    expect(forced.machine.context.record?.session.state).toBe("dormant");
    expect(forced.machine.context.record?.turns[0]).toMatchObject({
      status: "interrupted",
      interruptUnconfirmedAt: AT,
    });
    expect(stepModel(forced, { type: "continue" }, claude).rejection).toBeNull();
  });
});
