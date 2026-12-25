import { expect, test } from "bun:test";
import {
  Attempt,
  CheckReceipt,
  Constellation,
  ConstellationQuestion,
  ConstellationResult,
  OpenQuestion,
  QuestionDraft,
  SessionId,
  ToolCallReference,
  TurnId,
} from "@polaris/protocol";
import { Effect, Predicate, Schema, Struct } from "effect";
import { graphResult } from "../../constellation/service.ts";
import { mixedRecord } from "../../constellation/statusView.testing.ts";
import { B, draft, report } from "../../engine/constellation.testing.ts";
import { fakeCommands, leadBinding, workerBinding } from "../testing.ts";
import { claimSummary } from "./claimInput.ts";
import type { ConstellationCommands } from "./shared.ts";
import { constellationTools } from "./index.ts";

/** The worker's own Attempt is B's `b1` in the mixed graph, under workerBinding's id. */
const OWN = Attempt.make(
  Struct.assign(draft(B, "b1", workerBinding.sessionId), {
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

const ASKED = "Which base should I use?";

/** The graph after the owning Host decided the ask: its open question carries the minted id. */
const decided = () =>
  Constellation.make(
    Struct.assign(graph(), {
      openQuestions: [
        OpenQuestion.make({
          attemptId: workerBinding.attemptId,
          question: ConstellationQuestion.make({
            id: "q3",
            to: "lead",
            text: ASKED,
            blocking: true,
          }),
          askedAt: graph().updatedAt,
        }),
      ],
    })
  );

const setup = (current: () => Constellation = graph) => {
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
          constellation: current(),
        })
      ),
    claimDraft: {
      receipt: (_binding, match) =>
        Effect.sync(() => {
          receiptsAsked.push(match);

          return new ToolCallReference({
            hostId: OWN.hostId,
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
        hostId: OWN.hostId,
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

test("claim's summary names each pass that verifies nothing, once the receipts are judged", () => {
  const item = new ToolCallReference({
    hostId: OWN.hostId,
    sessionId: workerBinding.sessionId,
    turnId: TurnId.make("t9"),
    itemId: "cmd-9",
  });

  const sent = report("polaris/A", "def5678");

  const judged = [
    CheckReceipt.cases.Verified.make({ label: "lint", item, code: "claimed" }),
    CheckReceipt.cases.Reported.make({
      label: "tests",
      text: "Exited 0 on earlier code",
      exitCode: 0,
      ran: { item, by: "worker", code: "other" },
    }),
  ];

  expect(claimSummary(sent, { receipts: judged })).toEndWith(
    '1 of 2 receipts verified. Not verified: "tests" on earlier code.'
  );
});

test("claim keeps a given branch and commits without listing commits in git", async () => {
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
  expect(command.claim.commits).toEqual(["abc1234"]);
  expect(commitsAsked).toEqual([]);
});

test("ask sends a draft without an id and reports the id the deciding Host gave it", async () => {
  const { tools, calls } = setup(decided);

  const result = await call(tools, "ask", { text: ASKED, blocking: true });
  const command = calls[0]?.command;

  if (!Predicate.isTagged(command, "WorkerAsk")) throw new Error("No question submitted");
  expect(command.question).toEqual(QuestionDraft.make({ to: "lead", text: ASKED, blocking: true }));
  expect(result.content[0]?.text).toStartWith("Question q3 recorded for the Lead (blocking).");
});

test("a remote ask, queued for the owning Host, says the id is still to come", async () => {
  const { tools } = setup();

  const result = await call(tools, "ask", { text: ASKED, to: "user" });

  expect(result.content[0]?.text).toStartWith(
    "Question recorded for the user; the Constellation's Host gives it its id."
  );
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
