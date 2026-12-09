import { expect, test } from "bun:test";
import {
  Actor,
  AnswerAction,
  ConstellationEvent,
  ConstellationQuestion,
  MessageTarget,
  PersonId,
  SessionId,
  ShareId,
  TaskDefinition,
  TurnId,
} from "@polaris/protocol";
import {
  AT,
  B,
  C,
  CID,
  LEAD,
  apply,
  ctx,
  dispatched,
  draft,
  foldDecision,
} from "../../engine/constellation.testing.ts";
import { digestPrompt } from "./format.ts";
import { pendingInputs } from "./messages.ts";
import { WATCH_PROMPT_BYTES, watchPage } from "./watchPage.ts";

const as = (sessionId: SessionId) => ctx({ binding: { kind: "session", sessionId } });

const worker = draft();

const navigator = SessionId.make("navigator");

const attached = () => {
  const base = dispatched();

  return foldDecision(base, [
    ConstellationEvent.cases.NavigatorAttached.make({
      constellationId: CID,
      revision: base.graph.revision + 1,
      sessionId: navigator,
    }),
  ]);
};

test("delivered messages name the journaled senders and distinguish a typed answer", () => {
  const asked = apply(
    attached(),
    C.WorkerAsk.make({
      constellationId: CID,
      attemptId: worker.id,
      question: new ConstellationQuestion({
        id: "q1",
        text: "Which format?",
        to: "user",
        blocking: true,
      }),
    }),
    as(worker.sessionId)
  );

  const note = "CSV is available.";

  const toWorker = C.Message.make({
    constellationId: CID,
    target: MessageTarget.cases.Worker.make({ attemptId: worker.id }),
    text: note,
  });

  const fromLead = apply(asked, toWorker, as(LEAD));
  const fromUser = apply(fromLead, toWorker);

  const fromNavigator = apply(
    fromUser,
    C.Message.make({ ...toWorker, target: MessageTarget.cases.Lead.make({}) }),
    as(navigator)
  );

  const answered = apply(
    fromNavigator,
    C.Answer.make({
      constellationId: CID,
      action: AnswerAction.cases.Question.make({
        attemptId: worker.id,
        questionId: "q1",
        text: note,
      }),
    })
  );

  expect(pendingInputs(fromLead)[0]?.text).toContain(
    "A blocking question for the user is still open."
  );
  expect(pendingInputs(answered).map(({ text }) => text.split(" · ")[0])).toEqual([
    "Polaris message from the Lead",
    "Polaris operator message from the user",
    "Polaris message from the Navigator",
    'Polaris answer from the user to question "q1"',
  ]);
});

test("worker delivery names the Teammate who sent a message and a typed answer", () => {
  const asked = apply(
    dispatched(),
    C.WorkerAsk.make({
      constellationId: CID,
      attemptId: worker.id,
      question: new ConstellationQuestion({
        id: "q1",
        text: "Which format?",
        to: "user",
        blocking: true,
      }),
    }),
    as(worker.sessionId)
  );

  const teammate = ctx({
    binding: {
      kind: "user",
      actor: Actor.cases.Teammate.make({
        shareId: ShareId.make("share_1"),
        personId: PersonId.make("p1"),
        name: 'Example "QA"\nTeammate',
      }),
    },
  });

  const told = apply(
    asked,
    C.Message.make({
      constellationId: CID,
      target: MessageTarget.cases.Worker.make({ attemptId: worker.id }),
      text: "CSV is available.",
    }),
    teammate
  );

  const answered = apply(
    told,
    C.Answer.make({
      constellationId: CID,
      action: AnswerAction.cases.Question.make({
        attemptId: worker.id,
        questionId: "q1",
        text: "CSV, please.",
      }),
    }),
    teammate
  );

  expect(pendingInputs(answered).map(({ text }) => text.split(" · ")[0])).toEqual([
    'Polaris operator message from "Example \\"QA\\"\\nTeammate" (a Teammate)',
    'Polaris answer from "Example \\"QA\\"\\nTeammate" (a Teammate) to question "q1"',
  ]);
});

test("a proposal's authored fields stay inside their digest labels", () => {
  const proposed = apply(
    dispatched(),
    C.WorkerPropose.make({
      constellationId: CID,
      attemptId: worker.id,
      task: new TaskDefinition({
        id: B,
        kind: "task",
        title: "Tidy logs\rTitle continuation",
        group: "Logging\u2028Group continuation",
        area: ["src\nArea continuation"],
        criteria: ["Retain events\nCriterion continuation"],
        brief: "Start with the format.\u0085Brief continuation.",
      }),
    }),
    as(worker.sessionId)
  );

  const prompt = digestPrompt(proposed);
  expect(prompt).toContain('"Tidy logs\\rTitle continuation"');
  expect(prompt).toContain('group: "Logging\\u2028Group continuation"');
  expect(prompt).toContain('Area: "src\\nArea continuation"');
  expect(prompt).toContain('"Retain events\\nCriterion continuation"');
  expect(prompt).toContain("> Start with the format.\n> Brief continuation.");
});

test("Watch pages quote Lead messages, earlier replies and recovered text", () => {
  const record = attached();

  const bodies = new Map([
    [TurnId.make("earlier"), "Earlier reply.\rEarlier detail."],
    [TurnId.make("latest"), "Latest message.\nLatest detail."],
    [TurnId.make("recovered"), "Recovered reply.\u2028Recovered detail."],
  ]);

  const turnIds = [...bodies.keys()];
  const [earlier, , recovered] = turnIds;

  if (earlier === undefined || recovered === undefined) throw new Error("Missing fixture Turns");
  const signalRevision = record.graph.revision;
  const prior = { endedAt: AT, endSequence: 1, reply: true, ceiling: true };

  const page = watchPage(
    { ...record, watch: record.watch && { ...record.watch, pending: new Map([[earlier, prior]]) } },
    {
      pending: {
        turnIds,
        turnEnds: turnIds.map((turnId) => ({ turnId, endedAt: AT })),
        questions: [],
        signals: [
          [
            signalRevision,
            { cause: "Lead message", at: AT, text: "Earlier note.\r\nEarlier note detail." },
          ],
          [
            signalRevision + 1,
            { cause: "Lead message", at: AT, text: "New note.\r\nNew note detail." },
          ],
        ],
        final: null,
        key: "",
      },
      recovery: {
        revision: signalRevision,
        turnIds: new Set([recovered]),
        questionKeys: new Set(),
        signalRevisions: new Set([signalRevision]),
      },
      message: (id) => bodies.get(id),
      status: "Graph summary.\nGraph detail.",
      steered: false,
    }
  );

  expect(page.prompt).toContain("> Latest message.\n> Latest detail.");
  expect(page.prompt).toContain("> New note.\n> New note detail.");
  expect(page.prompt).toContain("> Earlier note.\n> Earlier note detail.");
  expect(page.prompt).toContain("> Recovered reply.\n> Recovered detail.");
  expect(page.prompt).toContain("> Earlier reply.\n> Earlier detail.");
  expect(page.prompt).toContain("> Graph summary.\n> Graph detail.");
  expect(page.prefix.turnEnds.map(({ turnId }) => turnId)).toEqual(turnIds);
  expect(Buffer.byteLength(JSON.stringify(page.prompt))).toBeLessThanOrEqual(WATCH_PROMPT_BYTES);
});
