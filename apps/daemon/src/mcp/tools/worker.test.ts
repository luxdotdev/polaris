import { expect, test } from "bun:test";
import {
  Attempt,
  AttemptId,
  CheckReceipt,
  Constellation,
  ConstellationQuestion,
  ConstellationResult,
  HostId,
  LogbookEntry,
  LogbookPage,
  Sequence,
  SessionId,
  ToolCallReference,
  TurnId,
} from "@polaris/protocol";
import { Effect, Predicate, Schema, Struct } from "effect";
import { graphResult } from "../../constellation/service.ts";
import { mixedRecord } from "../../constellation/statusView.testing.ts";
import { B, draft } from "../../engine/constellation.testing.ts";
import { fakeCommands, leadBinding, workerBinding } from "../testing.ts";
import type { ConstellationCommands } from "./shared.ts";
import { constellationTools } from "./index.ts";

/** The worker's own Attempt is B's `b1` in the mixed graph, under workerBinding's id. */
const OWN = Attempt.make(
  Struct.assign(draft(B, "b1"), {
    id: workerBinding.attemptId,
    claim: null,
  })
);

const graph = () => {
  const record = mixedRecord();

  return Constellation.make(
    Struct.assign(record.graph, {
      attempts: record.graph.attempts.map((a) => (a.id === "b1" ? OWN : a)),
    })
  );
};

const question = (attemptId: string, id: string, sequence: number) =>
  LogbookEntry.cases.Question.make({
    id: `${sequence}:${B}`,
    sequence: Sequence.make(sequence),
    taskId: B,
    attemptId: AttemptId.make(attemptId),
    attempt: 1,
    at: graph().updatedAt,
    author: "worker",
    text: "?",
    question: ConstellationQuestion.make({ id, to: "lead", text: "?", blocking: false }),
  });

const setup = () => {
  const fake = fakeCommands();
  const commitsAsked: Array<ReadonlyArray<string>> = [];
  const receiptsAsked: Array<unknown> = [];

  const commands: ConstellationCommands = {
    ...fake.commands,
    status: () =>
      Effect.succeed(
        new ConstellationResult({
          summary: "Outline.",
          next: "Continue.",
          revision: 3,
          sequence: null,
          constellation: graph(),
        })
      ),
    logbook: {
      read: () =>
        Effect.succeed(
          new LogbookPage({
            constellationId: workerBinding.constellationId,
            taskId: B,
            attempts: [],
            entries: [
              question(workerBinding.attemptId, "q1", 4),
              question("other-attempt", "q7", 5),
              question(workerBinding.attemptId, "base", 6),
            ],
            cursor: Sequence.make(6),
          })
        ),
    },
    claimDraft: {
      receipt: (_binding, match) =>
        Effect.sync(() => {
          receiptsAsked.push(match);

          return new ToolCallReference({
            hostId: HostId.make("host"),
            sessionId: workerBinding.sessionId,
            turnId: TurnId.make("t9"),
            itemId: "cmd-9",
          });
        }),
      commits: (worktree, base, head) =>
        Effect.sync(() => {
          commitsAsked.push([worktree, base, head]);

          return ["abc1234 first (ENG-1)", "def5678 second (ENG-1)"];
        }),
    },
  };

  return {
    ...fake,
    commands,
    tools: constellationTools(workerBinding, commands),
    commitsAsked,
    receiptsAsked,
  };
};

const call = (tools: ReturnType<typeof constellationTools>, name: string, input: Schema.Json) =>
  tools.find((t) => t.name === name)!.call(input);

test("claim needs only head, receipts and summary: branch, commits and the lists are filled in", async () => {
  const { tools, calls, commitsAsked, receiptsAsked } = setup();

  const result = await call(tools, "claim", {
    head: "def5678",
    receipts: [
      { label: "tests", command: "bun test src/x" },
      { label: "smoke", text: "skipped: no simulator" },
    ],
    summary: "Done.",
  });

  expect(result.isError).not.toBe(true);
  const command = calls[0]?.command;

  if (!Predicate.isTagged(command, "WorkerClaim")) throw new Error("No claim submitted");

  expect(command.claim.branch).toBe(OWN.branch);
  expect(commitsAsked).toEqual([[OWN.worktree, OWN.base, "def5678"]]);
  expect(command.claim.commits).toEqual(["abc1234 first (ENG-1)", "def5678 second (ENG-1)"]);
  expect(receiptsAsked).toEqual([{ command: "bun test src/x" }]);
  expect(command.claim.receipts[0]).toEqual(
    CheckReceipt.cases.Verified.make({
      label: "tests",
      item: new ToolCallReference({
        hostId: HostId.make("host"),
        sessionId: workerBinding.sessionId,
        turnId: TurnId.make("t9"),
        itemId: "cmd-9",
      }),
    })
  );
  expect([
    command.claim.notDone,
    command.claim.followups,
    command.claim.questions,
    command.claim.outsideArea,
    command.claim.decisions,
  ]).toEqual([[], [], [], [], []]);
  expect(result.content[0]?.text).toStartWith(
    `Claim recorded for review: def5678 on ${OWN.branch}, 2 commits, 1 of 2 receipts verified.`
  );
});

test("claim keeps a given branch and commits without reading the Attempt or git", async () => {
  const { tools, calls, commitsAsked } = setup();

  await call(tools, "claim", {
    branch: "elsewhere",
    head: "abc1234",
    commits: ["abc1234"],
    receipts: [{ label: "tests", itemId: "cmd-9" }],
    summary: "Done.",
  });

  const command = calls[0]?.command;

  if (!Predicate.isTagged(command, "WorkerClaim")) throw new Error("No claim submitted");
  expect(command.claim.branch).toBe("elsewhere");
  expect(commitsAsked).toEqual([]);
});

test("ask takes the text alone, mints the next q-id this Attempt hasn't used and says it", async () => {
  const { tools, calls } = setup();

  const result = await call(tools, "ask", { text: "Which base should I use?", blocking: true });

  const command = calls[0]?.command;

  if (!Predicate.isTagged(command, "WorkerAsk")) throw new Error("No question submitted");
  expect(command.question).toEqual(
    ConstellationQuestion.make({
      id: "q2",
      to: "lead",
      text: "Which base should I use?",
      blocking: true,
    })
  );
  expect(result.content[0]?.text).toStartWith("Question q2 recorded for the Lead (blocking).");
});

test("a worker's status ends in its own next step, never a Lead's", () => {
  const record = mixedRecord();

  const worker = graphResult(record, null, false, undefined, undefined, undefined, {
    reader: SessionId.make("worker"),
  });

  const lead = graphResult(record, null, false, undefined, undefined, undefined, {
    reader: record.graph.leadSessionId,
  });

  expect(worker.next).toBe("Continue your Task; claim when your branch holds the work.");
  expect(lead.next).toBe("Answer the open questions.");
});

test("worker and Lead status descriptions differ: the worker's never mentions Lead Turns", () => {
  const description = (tools: ReturnType<typeof constellationTools>) =>
    tools.find((t) => t.name === "status")!.description;

  const worker = description(setup().tools);
  const lead = description(constellationTools(leadBinding, fakeCommands().commands));

  expect(worker).not.toContain("Lead Turns");
  expect(lead).toContain("Lead Turns");
});

test("propose's description names the Task fields it needs", () => {
  const propose = setup().tools.find((t) => t.name === "propose")!;

  expect(propose.description).toContain("{ id, title, kind: task|gate, brief, deps? }");
});
