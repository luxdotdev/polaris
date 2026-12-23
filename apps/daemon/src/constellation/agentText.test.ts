/** Agent-written text is bounded before it reaches another agent's Turn (ENG-1375). */
import { describe, expect, test } from "bun:test";
import {
  AnswerAction,
  ConstellationEvent,
  ConstellationQuestion,
  MessageTarget,
  NotificationItem,
} from "@polaris/protocol";
import type { ConstellationBinding } from "../engine/constellation.inputs.ts";
import { decideConstellation } from "../engine/constellation.ts";
import {
  apply,
  B,
  C,
  CID,
  ctx,
  dispatched,
  draft,
  foldDecision,
  LEAD,
} from "../engine/constellation.testing.ts";
import { digestPrompt } from "./delivery/format.ts";
import { pendingInputs } from "./delivery/messages.ts";

const attemptId = draft().id;

const worker: ConstellationBinding = { kind: "session", sessionId: draft().sessionId };

const lead: ConstellationBinding = { kind: "session", sessionId: LEAD };

const user: ConstellationBinding = { kind: "user" };

const block = (reason: string) =>
  C.WorkerBlock.make({ constellationId: CID, attemptId, on: [], reason });

const ask = (text: string, id = "base") =>
  C.WorkerAsk.make({
    constellationId: CID,
    attemptId,
    question: new ConstellationQuestion({ id, to: "lead", text, blocking: false }),
  });

const message = (text: string) =>
  C.Message.make({
    constellationId: CID,
    target: MessageTarget.cases.Worker.make({ attemptId }),
    text,
  });

const answer = (text: string) =>
  C.Answer.make({
    constellationId: CID,
    action: AnswerAction.cases.Question.make({ attemptId, questionId: "base", text }),
  });

const asked = apply(dispatched(), ask("Which base?"), ctx({ binding: worker }));

describe("text an agent writes for another", () => {
  test.each([
    ["a block reason", worker, block, 4_000],
    ["a question", worker, (text: string) => ask(text, "next"), 4_000],
    ["the Lead's message", lead, message, 32_000],
    ["the Lead's answer", lead, answer, 32_000],
  ] as const)("%s over its limit is refused, and one at it is taken", (_, binding, make, limit) => {
    const codes = (length: number) =>
      decideConstellation(
        asked,
        make("x".repeat(length)),
        ctx({ binding })
      ).rejection?.findings.map(({ code }) => code) ?? [];

    expect(codes(limit)).toEqual([]);
    expect(codes(limit + 1)).toEqual(["E-TEXT-LENGTH"]);
  });

  test("a peer message over the limit is refused", () => {
    const text = "x".repeat(32_001);
    const command = C.WorkerMessage.make({ constellationId: CID, attemptId, to: B, text });
    const { rejection } = decideConstellation(asked, command, ctx({ binding: worker }));
    expect(rejection?.findings.map(({ code }) => code)).toEqual(["E-TEXT-LENGTH"]);
  });

  test("the user's message is never cut", () => {
    const long = `${"x".repeat(40_000)}END`;
    const sent = apply(asked, message(long), ctx({ binding: user }));
    expect(pendingInputs(sent)[0]?.text).toContain("END");
  });
});

describe("text recorded before the limits", () => {
  const legacy = (events: ReadonlyArray<ConstellationEvent>) => foldDecision(asked, events);
  const revision = asked.graph.revision + 1;

  test("a peer message is cut and says so", () => {
    const record = legacy([
      ConstellationEvent.cases.PeerMessage.make({
        constellationId: CID,
        revision,
        from: attemptId,
        to: attemptId,
        text: "x".repeat(1_000_000),
      }),
    ]);

    const text = pendingInputs(record)[0]?.text ?? "";
    expect(text.length).toBeLessThan(33_000);
    expect(text).toContain("cut by Polaris");
  });

  test("a digest holds 64,000 characters of updates, cuts a huge one and counts the rest", () => {
    const record = legacy(
      Array.from({ length: 12 }, (_, index) =>
        ConstellationEvent.cases.NotificationQueued.make({
          constellationId: CID,
          revision: revision + index,
          notification: {
            id: `blocked-${index}`,
            queuedAt: "2026-10-02T00:00:00.000Z",
            item: NotificationItem.cases.Blocked.make({
              taskId: draft().taskId,
              attemptId,
              on: [],
              reason: "x".repeat(100_000),
            }),
          },
        })
      )
    );

    const prompt = digestPrompt(record);
    expect(prompt.length).toBeLessThan(65_000);
    expect(prompt).toContain("status or logbook_read has the rest");
    expect(prompt).toMatch(/\d+ more updates were left out for length; read status\./);
  });
});
