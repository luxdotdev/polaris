import { expect, test } from "bun:test";
import {
  CheckReceipt,
  Claim,
  ConstellationFinding,
  ConstellationRejected,
  ConstellationResult,
  PlanOperation,
  ReviewAction,
  SessionId,
  TaskDefinition,
  TaskId,
  ToolCallReference,
  TurnId,
  TurnItem,
  WorkerPlacement,
  type ConstellationCommand,
} from "@polaris/protocol";
import { Effect, Predicate, Schema, Struct } from "effect";
import { decideConstellation } from "../../engine/constellation.ts";
import {
  A,
  B,
  C,
  CID,
  G,
  HOST,
  LEAD,
  claimed,
  ctx,
  report,
  dispatched,
  draft,
  foldDecision,
  planned,
  task,
} from "../../engine/constellation.testing.ts";
import type { RecordedCheck } from "../../engine/constellation.inputs.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { McpBinding } from "../binding.ts";
import { unavailableCommands } from "./unavailable.ts";
import { ClaimInput, claimOf } from "./claimInput.ts";
import { FriendlyAnswer, FriendlyReview } from "./inputs.ts";
import { constellationTools, type ConstellationCommands } from "./index.ts";

const Review = FriendlyReview.cases;

const lead = McpBinding.cases.Lead.make({ sessionId: LEAD, constellationId: CID });

const refused = (code: string, fix: string) =>
  new ConstellationRejected({
    findings: [new ConstellationFinding({ code, message: code, fix })],
    graph: null,
    revision: 0,
  });

/** The real decider over one graph; a Dispatch starts a2, a3… in sessions named for their Task. */
const graphCommands = (
  start: ConstellationRecord,
  recordedChecks: ReadonlyArray<RecordedCheck> = []
) => {
  let record = start;
  const sent: Array<ConstellationCommand> = [];

  const result = () =>
    new ConstellationResult({
      summary: "Recorded.",
      next: "Dispatch ready tasks or update the graph.",
      revision: record.graph.revision,
      sequence: null,
      constellation: record.graph,
    });

  const prepared = (command: ConstellationCommand) => {
    const n = record.graph.attempts.length + 2;

    if (Predicate.isTagged(command, "Dispatch"))
      return ctx({
        recordedChecks,
        attempts: command.tasks.map((t, i) =>
          draft(t.taskId, `a${n + i}`, SessionId.make(`worker-${t.taskId}`))
        ),
      });

    if (Predicate.isTagged(command, "Review") && Predicate.isTagged(command.action, "SendBack"))
      return ctx({ recordedChecks, attempts: [draft(A, `a${n}`, SessionId.make("worker"))] });

    return ctx({ recordedChecks });
  };

  const commands: ConstellationCommands = {
    command: (_binding, _id, command) => {
      sent.push(command);
      const decision = decideConstellation(record, command, prepared(command));

      if (decision.rejection !== null) return Effect.fail(decision.rejection);
      record = foldDecision(record, decision.events);

      return Effect.succeed(result());
    },
    status: () => Effect.succeed(result()),
    resolve: (_binding, _id, kind, name) => {
      if (kind === "attempt") {
        const found = record.graph.attempts.findLast((a) => a.taskId === name || a.id === name);

        return found === undefined
          ? Effect.fail(refused("E-REFERENCE", "Use an exact id from status."))
          : Effect.succeed(found.id);
      }

      if (kind === "host")
        return name === "local" ? Effect.succeed(HOST) : Effect.fail(refused("E-REFERENCE", "x"));

      return Effect.succeed(name);
    },
    logbook: unavailableCommands.logbook,
  };

  return { commands, sent, current: () => record };
};

const call = async <A>(commands: ConstellationCommands, name: string, input: A) => {
  const tool = constellationTools(lead, commands).find((t) => t.name === name);

  if (tool === undefined) throw new Error(`No ${name}`);

  const result = await tool.call(
    Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(JSON.stringify(input))
  );

  return { result, text: result.content[0]?.text ?? "" };
};

const claimedRevision = (record: ConstellationRecord) => record.graph.revision;

test("Accept with no mergedHead or receipts merges the claimed head on the Claim's own receipts", async () => {
  const record = claimed();
  const { commands, sent } = graphCommands(record);

  const { result, text } = await call(commands, "review", {
    task: "A",
    revision: claimedRevision(record),
    action: Review.Accept.make({}),
  });

  expect(result.isError).not.toBe(true);
  expect(sent[0]).toMatchObject({
    action: ReviewAction.cases.Accept.make({ mergedHead: "head", receipts: [] }),
  });
  expect(text).toStartWith("Accepted A at head; merged into the lead branch.");
});

test("Accept takes an extra receipt in claim's flat shape", async () => {
  const record = claimed();
  const { commands, sent } = graphCommands(record);

  await call(commands, "review", {
    task: "A",
    revision: claimedRevision(record),
    action: Review.Accept.make({ receipts: [{ label: "lead rerun", text: "12 pass" }] }),
  });

  expect(sent[0]).toMatchObject({
    action: {
      receipts: [CheckReceipt.cases.Reported.make({ label: "lead rerun", text: "12 pass" })],
    },
  });
});

test("Accept with no mergedHead before any Claim is refused with what to do, and sends nothing", async () => {
  const { commands, sent } = graphCommands(dispatched());

  const { result, text } = await call(commands, "review", {
    task: "A",
    revision: 1,
    action: Review.Accept.make({}),
  });

  expect(result.isError).toBe(true);
  expect(text).toContain("E-REVIEW: Attempt a1 has no Claim to review");
  expect(text).toContain("Fix: Wait for a Claim or stop the Attempt.");
  expect(sent).toHaveLength(0);
});

test("SendBack with no worker goes back to the same worker session and names the new Attempt", async () => {
  const record = claimed();
  const { commands, sent } = graphCommands(record);

  const { result, text } = await call(commands, "review", {
    task: "A",
    revision: claimedRevision(record),
    action: Review.SendBack.make({ reason: "Add the regression test." }),
  });

  expect(result.isError).not.toBe(true);
  expect(sent[0]).toMatchObject({
    action: {
      worker: WorkerPlacement.cases.Existing.make({ sessionId: SessionId.make("worker") }),
    },
  });
  expect(text).toStartWith("Sent A back; Attempt a3 runs in session worker on polaris/A.");
});

test("dispatch without a host starts local workers and says which Task runs where", async () => {
  const { commands, sent } = graphCommands(planned());

  const { result, text } = await call(commands, "dispatch", {
    tasks: [{ taskId: "A", worker: {} }],
  });

  expect(result.isError).not.toBe(true);
  expect(sent[0]).toMatchObject({
    tasks: [{ worker: WorkerPlacement.cases.New.make({ hostId: HOST }) }],
  });
  expect(text).toStartWith("Dispatched A → session worker-A on polaris/A.");
  expect(text).toEndWith("Next: Workers are running; their Claims arrive as Turns.");
});

test("dispatch that starts nothing says so instead of claiming a dispatch", async () => {
  const { commands } = graphCommands(dispatched());

  const { text } = await call(commands, "dispatch", { defaultWorker: {} });

  expect(text).toStartWith("No new Attempt started");
});

test("plan names each Task it changed with the revision Edit needs next", async () => {
  const record = planned([task(A)]);
  const { commands } = graphCommands(record);

  const { text } = await call(commands, "plan", {
    operations: [
      Schema.encodeSync(PlanOperation)(PlanOperation.cases.Add.make({ task: task(B) })),
      Schema.encodeSync(PlanOperation)(
        PlanOperation.cases.Edit.make({ taskId: A, revision: 0, task: { title: "Renamed" } })
      ),
    ],
  });

  expect(text).toStartWith("Added B (rev 0). Edited A (rev 1).");
});

test("plan names README and test files shared by parallel Tasks, not ordered Tasks", async () => {
  const files = ["docs/README.md", "src/parser.test.ts", "src/parser.ts"];

  const withArea = (draft: TaskDefinition) =>
    TaskDefinition.make(Struct.assign(draft, { area: files }));

  const { commands } = graphCommands(planned([withArea(task(A))]));
  const middle = TaskId.make("Middle");

  const { result, text } = await call(commands, "plan", {
    operations: [withArea(task(B)), task(middle, [B]), withArea(task(G, [middle]))].map((draft) =>
      Schema.encodeSync(PlanOperation)(PlanOperation.cases.Add.make({ task: draft }))
    ),
  });

  expect(result.isError).not.toBe(true);
  expect(text).toContain("A and B both list docs/README.md, src/parser.test.ts");
  expect(text).toContain("A and G both list docs/README.md, src/parser.test.ts");
  expect(text).not.toContain("B and G both list");
  expect(text).not.toContain("src/parser.ts");
});

const progressAfterClaim = (record: ConstellationRecord) => {
  const attempt = record.graph.attempts[0]!;

  const decision = decideConstellation(
    record,
    C.WorkerProgress.make({ constellationId: CID, attemptId: attempt.id, note: "Still available" }),
    ctx({ binding: { kind: "session", sessionId: attempt.sessionId } })
  );

  if (decision.rejection !== null) throw decision.rejection;

  return foldDecision(record, decision.events);
};

test("review refreshes a stale Attempt revision from the same Claim", async () => {
  const record = claimed();
  const attempt = record.graph.attempts[0]!;
  const updated = progressAfterClaim(record);
  const { commands, current, sent } = graphCommands(updated);

  const { result, text } = await call(commands, "review", {
    task: "A",
    revision: attempt.revision,
    action: Review.Accept.make({}),
  });

  expect(result.isError).not.toBe(true);
  expect(text).toStartWith("Accepted A at head;");
  expect(sent[0]).toMatchObject({ revision: updated.graph.attempts[0]?.revision });
  expect(current().graph.attempts[0]?.mergedHead).toBe(attempt.claim?.head);
});

test("a Claim replaced after review reads it is not accepted at the refreshed revision", async () => {
  const record = claimed();
  const attempt = record.graph.attempts[0]!;
  const updated = progressAfterClaim(record);
  const before = graphCommands(updated);
  const after = graphCommands(claimed(updated, report("polaris/A", "replacement")));
  const commands = { ...before.commands, command: after.commands.command };

  const { result, text } = await call(commands, "review", {
    task: "A",
    revision: attempt.revision,
    action: Review.Accept.make({}),
  });

  expect(result.isError).toBe(true);
  expect(text).toContain("E-REVISION");
  expect(after.current().graph.attempts[0]).toMatchObject({
    state: "review",
    claim: { head: "replacement" },
  });
});

test("a stale review cannot follow a replaced Claim back to its original SHA", async () => {
  const original = claimed();
  const seen = original.graph.attempts[0]!.revision;
  const current = claimed(claimed(original, report("polaris/A", "temporary")));
  const { commands } = graphCommands(current);

  const { result, text } = await call(commands, "review", {
    task: "A",
    revision: seen,
    action: Review.Accept.make({ mergedHead: "head" }),
  });

  expect(result.isError).toBe(true);
  expect(text).toContain("E-REVISION");
});

test("a short Task id and a reused local revision cannot review a replacement Attempt", async () => {
  const original = claimed();
  const seen = original.graph.attempts[0]!.revision;
  const before = graphCommands(original);

  const sentBack = await call(before.commands, "review", {
    task: "A",
    revision: original.graph.revision,
    action: Review.SendBack.make({ reason: "Review again." }),
  });

  expect(sentBack.result.isError).not.toBe(true);

  const retry = claimed(
    before.current(),
    Claim.make(
      Struct.assign(report(), {
        decisions: ["head stands: the earlier finding was incorrect."],
      })
    )
  );

  expect(retry.graph.attempts.at(-1)?.claimRevision).toBe(seen);

  const { commands, current } = graphCommands(retry);
  const action = Review.Accept.make({ mergedHead: "head" });
  const stale = await call(commands, "review", { task: "A", revision: seen, action });

  expect(stale.result.isError).toBe(true);
  expect(stale.text).toContain("E-REVISION");
  expect(current().graph.attempts.at(-1)?.state).toBe("review");

  const fresh = await call(commands, "review", {
    task: "A",
    revision: retry.graph.revision,
    action,
  });

  expect(fresh.result.isError).not.toBe(true);
  expect(current().graph.attempts.at(-1)?.state).toBe("accepted");
});

test("a proposal is accepted without a reason", async () => {
  const sent: Array<ConstellationCommand> = [];

  const commands: ConstellationCommands = {
    ...graphCommands(planned()).commands,
    command: (_b, _i, command) => {
      sent.push(command);

      return Effect.succeed(
        new ConstellationResult({ summary: "", next: "", revision: 1, sequence: null })
      );
    },
  };

  const { result, text } = await call(commands, "answer", {
    action: FriendlyAnswer.cases.Proposal.make({ proposalId: "p1", accept: true }),
  });

  expect(result.isError).not.toBe(true);
  expect(sent[0]).toMatchObject({ action: { proposalId: "p1", accept: true, reason: "" } });
  expect(text).toStartWith("Accepted proposal p1.");
});

/**
 * The Lead read Constellation revision G with A's first Claim; re-claims then carry the Attempt's
 * own revision up to G, so G is both a stale graph revision and this Claim's Attempt revision.
 */
const replacedUpTo = () => {
  let record = claimed();
  const seen = record.graph.revision;

  const gap = seen - record.graph.attempts[0]!.revision;
  expect(gap).toBeGreaterThan(0);

  for (let n = 0; n < gap; n++) record = claimed(record, report("polaris/A", `head-${n + 2}`));

  const attempt = record.graph.attempts[0]!;
  expect(attempt.revision).toBe(seen);
  expect(record.graph.revision).toBeGreaterThan(seen);

  return { record, seen, head: attempt.claim!.head };
};

test("a default Accept is refused when its revision may predate a replacement Claim (ENG-1235)", async () => {
  const { record, seen } = replacedUpTo();
  const { commands, sent } = graphCommands(record);

  const { result, text } = await call(commands, "review", {
    task: "A",
    revision: seen,
    action: Review.Accept.make({}),
  });

  expect(result.isError).toBe(true);
  expect(text).toContain("E-REVISION");
  expect(text).toContain("Fix: Read the current Claim with status");
  expect(sent).toHaveLength(0);
});

test("a default Accept at the current Revision line takes the replacement Claim's head", async () => {
  const { record, head } = replacedUpTo();
  const { commands, sent } = graphCommands(record);

  const { result } = await call(commands, "review", {
    task: "A",
    revision: record.graph.revision,
    action: Review.Accept.make({}),
  });

  expect(result.isError).not.toBe(true);
  expect(sent[0]).toMatchObject({ action: { mergedHead: head } });
});

test("a default Accept counts the receipts claim records from a worker's { label, command }", async () => {
  const start = dispatched();
  const attempt = start.graph.attempts.at(-1)!;

  const reference = new ToolCallReference({
    hostId: HOST,
    sessionId: attempt.sessionId,
    turnId: TurnId.make("t1"),
    itemId: "check",
  });

  const item = TurnItem.cases.CommandExecution.make({
    id: "check",
    command: "bun test",
    cwd: "/tmp",
    output: "3 pass",
    exitCode: 0,
    status: "completed",
  });

  const checks = [{ reference, item, code: "claimed" as const }];

  const claim = await Effect.runPromise(
    claimOf(
      Schema.decodeUnknownSync(ClaimInput)({
        head: "head",
        branch: "polaris/A",
        commits: ["head"],
        summary: "Implemented the task.",
        receipts: [{ label: "tests", command: "bun test" }],
      }),
      {
        attempt: Effect.succeed(attempt),
        caller: { kind: "session", sessionId: attempt.sessionId },
        draft: {
          receipt: () => Effect.succeed(reference),
          commits: () => Effect.succeed([]),
        },
      }
    )
  );

  const decision = decideConstellation(
    start,
    C.WorkerClaim.make({ constellationId: CID, attemptId: attempt.id, claim }),
    ctx({
      binding: { kind: "session", sessionId: attempt.sessionId },
      claimProbe: { dirtyPaths: [], branch: claim.branch, head: claim.head },
      recordedChecks: checks,
    })
  );

  expect(decision.rejection).toBeNull();
  const record = foldDecision(start, decision.events);
  const { commands, current } = graphCommands(record, checks);

  const { result } = await call(commands, "review", {
    task: "A",
    revision: claimedRevision(record),
    action: Review.Accept.make({}),
  });

  expect(result.isError).not.toBe(true);
  expect(current().graph.attempts.at(-1)?.evidence).toBe("verified");
});
