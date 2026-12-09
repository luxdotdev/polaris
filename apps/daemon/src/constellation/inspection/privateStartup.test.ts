import { expect, test } from "bun:test";
import {
  AreaException,
  CheckReceipt,
  Claim,
  CommandId,
  ConstellationEvent,
  ConstellationQuestion,
  PlanOperation,
} from "@polaris/protocol";
import { Effect } from "effect";
import {
  A,
  B,
  C,
  CID,
  LEAD,
  draft,
  report,
  task as taskDefinition,
} from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { Constellations } from "../service.ts";
import { prepareInspectorBrief } from "./brief.ts";
import { InspectionRunner } from "./runner.ts";
import { setup, STANDALONE, wait, WORKER, world } from "../delivery/testing.ts";

const worker = { kind: "session", sessionId: WORKER } as const;

const user = { kind: "user" } as const;

const task = {
  title: "Routine inspection title",
  brief: "Routine inspection brief",
  area: ["routine-area.ts"],
  criteria: ["Routine inspection criterion"],
  inspect: {},
};

const claim = new Claim({
  branch: "polaris/A",
  head: "head",
  summary: "Routine summary",
  receipts: [CheckReceipt.cases.Reported.make({ label: "Routine check", text: "Routine output" })],
  commits: ["head", "Routine commit description"],
  questions: [
    new ConstellationQuestion({ id: "q1", to: "lead", blocking: false, text: "Routine question" }),
  ],
  outsideArea: [new AreaException({ path: "routine-outside.ts", reason: "Routine reason" })],
  notDone: ["Routine limitation"],
  followups: ["Routine follow-up"],
  decisions: ["Routine decision"],
});

const peerHistory = Effect.gen(function* () {
  const store = yield* EventStore;
  const peer = draft(B, "peer", STANDALONE);
  yield* store.commit({
    commandId: null,
    decide: (model) =>
      Effect.succeed([
        ConstellationEvent.cases.AttemptStarted.make({
          constellationId: CID,
          revision: model.constellations.get(CID)!.graph.revision + 1,
          attempt: peer,
        }),
      ]),
  });
  yield* (yield* Constellations).command(
    { kind: "session", sessionId: peer.sessionId },
    CommandId.make("peer-note"),
    C.WorkerMessage.make({
      constellationId: CID,
      attemptId: peer.id,
      to: A,
      text: "Routine peer message",
    })
  );
});

const recordClaim = Effect.fnUntraced(function* (value: Claim, withHistory: boolean) {
  const graphs = yield* Constellations;
  const store = yield* EventStore;
  yield* setup(undefined, undefined, [taskDefinition(A), taskDefinition(B)]);
  yield* graphs.command(
    { kind: "session", sessionId: LEAD },
    CommandId.make("mark"),
    C.Plan.make({
      constellationId: CID,
      operations: [
        PlanOperation.cases.Edit.make({
          taskId: A,
          revision: (yield* store.model).constellations.get(CID)!.graph.tasks[0]!.revision,
          task,
        }),
      ],
    })
  );
  yield* graphs.command(
    user,
    CommandId.make("owner-note"),
    C.Note.make({ constellationId: CID, taskId: A, text: "Owner note" })
  );

  if (withHistory) {
    yield* peerHistory;
    yield* graphs.command(
      worker,
      CommandId.make("progress"),
      C.WorkerProgress.make({
        constellationId: CID,
        attemptId: draft().id,
        note: "Routine progress",
      })
    );
  }

  yield* graphs.command(
    worker,
    CommandId.make("claim"),
    C.WorkerClaim.make({ constellationId: CID, attemptId: draft().id, claim: value })
  );
});

test.each([WORKER, LEAD, STANDALONE])(
  "Inspector startup projects each source before persisting and running the Turn: %s",
  async (source) => {
    const w = world(":memory:", { inspections: true });
    await w.run(
      Effect.gen(function* () {
        yield* recordClaim(claim, true);
        const store = yield* EventStore;
        store.memoryPrivacy.bindShares(Effect.succeed([]));
        yield* store.memoryPrivacy.serialize(store.memoryPrivacy.recordExposure(source));

        const inspector = (yield* store.model).constellations.get(CID)!.graph.attempts[0]!
          .inspection!.sessionId;

        yield* (yield* InspectionRunner).refresh(CID);
        yield* wait(() => Effect.succeed(w.turns.some((turn) => turn.sessionId === inspector)));

        const index = w.turns.findIndex((turn) => turn.sessionId === inspector);
        const turn = w.turns[index]!;
        const prompt = turn.prompt;
        expect(w.prompts[index]).toBe(prompt);
        expect((yield* store.model).sessions.get(turn.sessionId)?.turns[0]?.prompt).toBe(prompt);
        expect(store.memoryPrivacy.exposed(turn.sessionId)).toBe(false);
        expect(prompt).toContain("Owner note");
        expect(prompt.includes("Routine peer message")).toBe(source !== STANDALONE);
        expect(prompt).toContain("Branch polaris/A at head");

        for (const value of [task.title, task.brief, ...task.criteria, ...task.area])
          expect(prompt.includes(value)).toBe(source !== LEAD);

        for (const value of [
          claim.summary,
          "Routine check",
          "Routine output",
          "Routine commit description",
          "Routine progress",
          "Routine question",
          "routine-outside.ts",
          "Routine reason",
          ...claim.notDone,
          ...claim.followups,
          ...claim.decisions,
        ])
          expect(prompt.includes(value)).toBe(source !== WORKER);

        const owner = yield* (yield* Constellations).logbook.read(user, {
          constellationId: CID,
          taskId: A,
        });

        expect(owner.entries.map((entry) => entry.text)).toContain("Routine progress");
        expect(owner.entries.map((entry) => entry.text)).toContain(claim.summary);
      })
    );
  }
);

test("a Workspace diff and a metadata-only Claim copy no Worker prose", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* recordClaim(report(undefined, undefined, ""), false);
      const store = yield* EventStore;
      const record = (yield* store.model).constellations.get(CID)!;
      const attempt = record.graph.attempts[0]!;
      const diff = "@@ -1 +1 @@\n-before\n+after";

      const render = yield* prepareInspectorBrief(
        store,
        record.graph,
        attempt,
        attempt.claim!,
        attempt.inspection!,
        "/tmp/inspection-checkout",
        diff
      );

      const prompt = yield* render(record, record.graph.tasks[0]!, (source) =>
        source === WORKER
          ? Effect.die("metadata attempted a protected transfer")
          : Effect.succeed(true)
      );

      expect(prompt).toContain(diff);
      expect(prompt).toContain("Branch polaris/A at head");
      expect(prompt).toContain("claims head");
    })
  );
});
