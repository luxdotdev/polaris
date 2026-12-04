import { expect, test } from "bun:test";
import {
  Attempt,
  AttemptCause,
  CheckReceipt,
  Constellation,
  HostId,
  Inspection,
  SessionId,
  ToolCallReference,
  TurnId,
} from "@polaris/protocol";
import { Effect, Schema, Struct } from "effect";
import { A, AT, B, draft, planned, report } from "../../engine/constellation.testing.ts";
import { graphResult } from "../../constellation/service.ts";
import { StatusTasks } from "../../constellation/statusJson.ts";
import { fakeCommands, leadBinding } from "../testing.ts";
import { constellationTools } from "./index.ts";

const verified = CheckReceipt.cases.Verified.make({
  label: "daemon tests",
  item: new ToolCallReference({
    hostId: HostId.make("host"),
    sessionId: SessionId.make("worker"),
    turnId: TurnId.make("t1"),
    itemId: "i1",
  }),
});

const reported = CheckReceipt.cases.Reported.make({
  label: "lint",
  text: "clean",
  command: "bun run lint",
  exitCode: 0,
});

/** A in review with an approved Inspection, B on its second Attempt after a send-back, G not started. */
const reviewRecord = () => {
  const record = planned();

  const claim = Struct.assign(report("polaris/A", "abc123"), {
    receipts: [verified, reported],
    notDone: ["docs page"],
  });

  const a1 = Attempt.make(
    Struct.assign(draft(A, "a1"), {
      state: "review" as const,
      revision: 3,
      claim,
      claimRevision: 2,
      previousClaimHead: "abc000",
      inspection: Inspection.make({
        id: "insp-1",
        sessionId: SessionId.make("inspector"),
        head: "abc123",
        accept: false,
        state: "approved",
        reason: "Meets the criteria.",
        startedAt: AT,
        endedAt: AT,
      }),
    })
  );

  const bOld = Attempt.make(
    Struct.assign(draft(B, "b-old"), {
      state: "rejected" as const,
      claim: report("polaris/B", "def456"),
      rejectedBy: "lead" as const,
      rejectionReason: "Missing the cleanup.\nAdd a regression test.",
    })
  );

  const b1 = draft(
    B,
    "b1",
    SessionId.make("worker"),
    AttemptCause.cases.SentBack.make({ ref: bOld.id })
  );

  return {
    ...record,
    graph: Constellation.make(Struct.assign(record.graph, { attempts: [a1, bOld, b1] })),
  };
};

const status = async (
  input: Record<string, boolean | string | number>,
  record = reviewRecord()
) => {
  const { commands } = fakeCommands();

  const tool = constellationTools(leadBinding, {
    ...commands,
    status: (_binding, _id, json, view) =>
      Effect.succeed(graphResult(record, null, json, undefined, undefined, undefined, view)),
  }).find((entry) => entry.name === "status")!;

  const result = await tool.call(input);

  return result.content[0]?.text ?? "";
};

const tasks = (text: string) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ tasks: StatusTasks })))(
    text.split("\n").find((line) => line.startsWith("{"))!
  ).tasks;

test("status JSON lists a Claim's head, checks, not-done and Inspection verdict without prose", async () => {
  const [a] = tasks(await status({ json: true }));

  expect(a).toMatchObject({ id: "A", state: "review", revision: 0, blockedBy: [] });
  expect(a?.attempt).toMatchObject({
    id: "a1",
    revision: 3,
    state: "review",
    branch: "polaris/A",
    cause: "Initial",
    follows: null,
    sentBack: null,
  });
  expect(a?.attempt?.claim).toEqual({
    head: "abc123",
    branch: "polaris/A",
    commits: ["abc123"],
    checks: [verified, reported],
    notDone: ["docs page"],
    followups: [],
    claimRevision: 2,
    previousHead: "abc000",
    summary: "Implemented the task.",
  });
  expect(a?.attempt?.inspection).toEqual({
    state: "approved",
    verdict: "approve",
    head: "abc123",
    reason: "Meets the criteria.",
    mergeRefusal: null,
  });
});

test("status JSON names the Attempt a send-back follows and Tasks with none", async () => {
  const [, b, g] = tasks(await status({ json: true }));

  expect(b?.attempt).toMatchObject({ id: "b1", cause: "SentBack", follows: "b-old", claim: null });
  expect(g).toMatchObject({ id: "G", kind: "gate", state: "waiting", blockedBy: ["A", "B"] });
  expect(g?.attempt).toBeNull();

  const stopped = reviewRecord();

  const settled = {
    ...stopped,
    graph: Constellation.make(
      Struct.assign(stopped.graph, { attempts: stopped.graph.attempts.slice(0, 2) })
    ),
  };

  expect(tasks(await status({ json: true }, settled))[1]?.attempt?.sentBack).toEqual({
    by: "lead",
    reason: "Missing the cleanup.\nAdd a regression test.",
  });
});

test("status JSON keeps tasks with since and task, and plain status stays text", async () => {
  expect(tasks(await status({ json: true, since: 0 })).map((t) => String(t.id))).toEqual([
    "A",
    "B",
    "G",
  ]);
  expect(tasks(await status({ json: true, task: "B" })).map((t) => String(t.id))).toEqual(["B"]);

  const text = await status({});

  expect(text).toContain("Claim abc123 · 2 receipts · 1 not done");
  expect(text).not.toContain('"tasks"');
});
