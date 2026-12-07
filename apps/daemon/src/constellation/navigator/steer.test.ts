import { describe, expect, test } from "bun:test";
import {
  AnswerAction,
  AttemptId,
  type ConstellationCommand,
  ConstellationEvent,
  MessageTarget,
  PlanOperation,
  SessionId,
  SetConstellationStateAction,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { decideConstellation } from "../../engine/constellation.ts";
import {
  B,
  C,
  CID,
  LEAD,
  ctx,
  dispatched,
  draft,
  foldDecision,
  task,
} from "../../engine/constellation.testing.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { canRead } from "../service.ts";

const NAV = SessionId.make("navigator");

const as = (sessionId: SessionId) => ({ kind: "session" as const, sessionId });

const attach = (record: ConstellationRecord) =>
  foldDecision(record, [
    ConstellationEvent.cases.NavigatorAttached.make({
      constellationId: CID,
      revision: record.graph.revision + 1,
      sessionId: NAV,
    }),
  ]);

const release = (record: ConstellationRecord) =>
  foldDecision(record, [
    ConstellationEvent.cases.NavigatorReleased.make({
      constellationId: CID,
      revision: record.graph.revision + 1,
      sessionId: NAV,
      reason: "completed",
    }),
  ]);

const attached = attach(dispatched());

const message = (target: MessageTarget) =>
  C.Message.make({ constellationId: CID, target, text: "Keep the old import path" });

const codes = (record: ConstellationRecord, sessionId: SessionId, command: ConstellationCommand) =>
  decideConstellation(record, command, ctx({ binding: as(sessionId) })).rejection?.findings.map(
    (f) => f.code
  ) ?? [];

const sent = (record: ConstellationRecord, sessionId: SessionId, command: ConstellationCommand) =>
  decideConstellation(record, command, ctx({ binding: as(sessionId) })).events.flatMap((e) =>
    Predicate.isTagged(e, "OperatorMessageSent") ? [{ by: e.by, target: e.target._tag }] : []
  );

describe("the Navigator steers only by messaging the Lead", () => {
  test("its message to the Lead commits, labeled as the Navigator's", () => {
    expect(sent(attached, NAV, message(MessageTarget.cases.Lead.make({})))).toEqual([
      { by: "navigator", target: "Lead" },
    ]);
  });

  test("only the attached Navigator's Lead can send it a direct message", () => {
    const input = message(MessageTarget.cases.Navigator.make({}));

    expect(sent(attached, LEAD, input)).toEqual([{ by: "lead", target: "Navigator" }]);
    expect(codes(attached, NAV, input)).toContain("E-AUTHORITY");
    expect(codes(release(attached), LEAD, input)).toContain("E-TARGET");
  });

  test("the Lead's own messages stay labeled as the Lead's", () => {
    expect(sent(attached, LEAD, message(MessageTarget.cases.All.make({})))).toEqual([
      { by: "lead", target: "All" },
    ]);
  });

  test.each([
    [
      "a worker message",
      message(MessageTarget.cases.Worker.make({ attemptId: AttemptId.make("a1") })),
    ],
    ["a message to all workers", message(MessageTarget.cases.All.make({}))],
    [
      "a plan edit",
      C.Plan.make({
        constellationId: CID,
        operations: [PlanOperation.cases.Add.make({ task: task(B) })],
      }),
    ],
    [
      "a state change",
      C.SetState.make({
        constellationId: CID,
        action: SetConstellationStateAction.cases.Pause.make({}),
      }),
    ],
    [
      "an answer to a proposal",
      C.Answer.make({
        constellationId: CID,
        action: AnswerAction.cases.Proposal.make({ proposalId: "p", accept: true, reason: "" }),
      }),
    ],
  ] as const)("%s from the Navigator is refused", (_, command) => {
    expect(codes(attached, NAV, command)).toContain("E-AUTHORITY");
  });

  test("it cannot confer decision authority on the Lead", () => {
    expect(
      codes(
        attached,
        NAV,
        C.Message.make({
          ...message(MessageTarget.cases.Lead.make({})),
          authority: "may_decide_and_continue",
        })
      )
    ).toContain("E-AUTHORITY");
  });

  test("once released, it can no longer message the Lead", () => {
    expect(codes(release(attached), NAV, message(MessageTarget.cases.Lead.make({})))).toContain(
      "E-AUTHORITY"
    );
  });
});

describe("canRead", () => {
  const stranger = SessionId.make("stranger");
  const worker = draft().sessionId;

  test.each([
    ["the user", { kind: "user" as const }, attached, true],
    ["the Lead", as(LEAD), attached, true],
    ["an active worker", as(worker), attached, true],
    ["the attached Navigator", as(NAV), attached, true],
    ["a released Navigator", as(NAV), release(attached), false],
    ["a Navigator of no graph", as(NAV), dispatched(), false],
    ["an unrelated session", as(stranger), attached, false],
  ] as const)("%s: %p", (_, binding, record, expected) => {
    expect(canRead(binding, record)).toBe(expected);
  });
});
