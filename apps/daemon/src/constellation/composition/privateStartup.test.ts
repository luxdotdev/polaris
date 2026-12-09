import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  AnswerAction,
  AreaException,
  CheckReceipt,
  Claim,
  CommandId,
  ConstellationEvent,
  ConstellationQuestion,
  DomainEvent,
  PersonId,
  PlanOperation,
  ReviewAction,
  SHARE_ROLE_GRANTS,
  SessionId,
  Share,
  ShareId,
  SharePerson,
  ShareTarget,
  TaskDefinition,
  WorkerPlacement,
} from "@polaris/protocol";
import { Effect } from "effect";
import { A, AT, B, C, CID, LEAD, draft, report, task } from "../../engine/constellation.testing.ts";
import { sendbackWorld } from "../../mcp/sendback.testing.ts";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { finish, send, session, setup, STANDALONE, WORKER, world } from "../delivery/testing.ts";
import { Constellations } from "../service.ts";
import { startAttempt } from "./workers.ts";

const user = { kind: "user" } as const;

const worker = { kind: "session", sessionId: WORKER } as const;

const lead = { kind: "session", sessionId: LEAD } as const;

const fresh = SessionId.make("fresh-worker");

const direct = (sessionId: SessionId) => ShareTarget.cases.Session.make({ sessionId });

const historicalShare = (sessionId: SessionId) =>
  new Share({
    id: ShareId.make("historical-share"),
    target: direct(sessionId),
    issuer: "https://example.com",
    person: new SharePerson({
      id: PersonId.make("guest"),
      login: "guest",
      name: "Guest",
      avatarUrl: null,
      commitEmail: null,
    }),
    role: "commenter",
    grant: SHARE_ROLE_GRANTS.commenter,
    createdAt: AT,
    expiresAt: "2099-01-01T00:00:00.000Z",
    revokedAt: AT,
  });

const privacySetup = Effect.fnUntraced(function* (source?: SessionId, covered?: SessionId) {
  const store = yield* EventStore;
  const privacy = store.memoryPrivacy;
  privacy.bindShares(Effect.succeed([]));

  if (source !== undefined) yield* privacy.serialize(privacy.recordExposure(source));

  if (covered !== undefined)
    yield* privacy.serialize(
      Effect.gen(function* () {
        expect(privacy.allowsTarget(yield* store.model, direct(covered))).toBe(true);
        privacy.bindShares(Effect.succeed([historicalShare(covered)]));
      })
    );
});

const details = [
  "Routine claim summary",
  "Routine check label",
  "Routine check output",
  "Routine check command",
  "Routine limitation",
  "Routine follow-up",
  "Routine question",
  "Routine exception",
  "Routine decision",
  "Routine unverified commit report",
];

const claim = new Claim({
  branch: "polaris/A",
  head: "head",
  commits: ["head", details[9]!],
  summary: details[0]!,
  receipts: [
    CheckReceipt.cases.Reported.make({
      label: details[1]!,
      text: details[2]!,
      command: details[3]!,
    }),
  ],
  notDone: [details[4]!],
  followups: [details[5]!],
  questions: [
    new ConstellationQuestion({ id: "q2", to: "lead", text: details[6]!, blocking: false }),
  ],
  outsideArea: [new AreaException({ path: "check.ts", reason: details[7]! })],
  decisions: [details[8]!],
});

const graphNow = Effect.gen(function* () {
  return (yield* (yield* EventStore).model).constellations.get(CID)!.graph;
});

const claimA = Effect.fnUntraced(function* (value: Claim) {
  const graphs = yield* Constellations;
  const first = (yield* graphNow).attempts[0]!;
  yield* graphs.command(
    worker,
    CommandId.make("claim"),
    C.WorkerClaim.make({ constellationId: CID, attemptId: first.id, claim: value })
  );

  return (yield* graphNow).attempts[0]!;
});

const acceptedDependency = Effect.fnUntraced(function* (value: Claim, recipient: SessionId) {
  const store = yield* EventStore;
  const graphs = yield* Constellations;
  const a = yield* claimA(value);
  yield* graphs.command(
    user,
    CommandId.make("accept"),
    C.Review.make({
      constellationId: CID,
      attemptId: a.id,
      revision: a.revision,
      action: ReviewAction.cases.Accept.make({ mergedHead: value.head, receipts: [] }),
    })
  );
  const b = draft(B, "b1", recipient);
  yield* store.commit({
    commandId: null,
    decide: (model) =>
      Effect.succeed([
        ...(recipient === fresh
          ? [DomainEvent.cases.SessionCreated.make({ session: session(recipient) })]
          : []),
        ConstellationEvent.cases.AttemptStarted.make({
          constellationId: CID,
          revision: model.constellations.get(CID)!.graph.revision + 1,
          attempt: b,
        }),
      ]),
  });

  return b;
});

test.each([
  { mode: "fresh private", recipient: fresh, protectedSource: true, covered: false, hasText: true },
  {
    mode: "reused private",
    recipient: STANDALONE,
    protectedSource: true,
    covered: false,
    hasText: true,
  },
  {
    mode: "reused previously shared",
    recipient: STANDALONE,
    protectedSource: true,
    covered: true,
    hasText: true,
  },
  { mode: "ordinary", recipient: STANDALONE, protectedSource: false, covered: true, hasText: true },
  {
    mode: "metadata only",
    recipient: fresh,
    protectedSource: true,
    covered: false,
    hasText: false,
  },
])(
  "accepted dependency startup: $mode",
  async ({ recipient, protectedSource, covered, hasText }) => {
    const file = join(tempDir("polaris-startup-privacy-"), "state.sqlite");
    const fenced = protectedSource && !covered && hasText;

    const w = world(file, {
      onRun: (turn) =>
        Effect.gen(function* () {
          const store = yield* EventStore;
          expect(store.memoryPrivacy.exposed(turn.sessionId)).toBe(fenced);
          expect((yield* store.model).sessions.get(recipient)?.turns.at(-1)?.prompt).toBe(
            turn.prompt
          );
        }),
    });

    await w.run(
      Effect.gen(function* () {
        yield* setup(undefined, undefined, [task(), task(B, [A])]);

        if (recipient === STANDALONE) {
          yield* send(recipient, "Previous work in the existing session");
          yield* finish(recipient);
        }

        const attempt = yield* acceptedDependency(
          hasText ? claim : report(undefined, undefined, ""),
          recipient
        );

        yield* privacySetup(protectedSource ? WORKER : undefined, covered ? recipient : undefined);
        yield* startAttempt(yield* graphNow, attempt);

        const turn = w.turns[0]!;
        expect(turn.index).toBe(recipient === fresh ? 0 : 1);
        expect(w.prompts).toEqual([turn.prompt]);
        expect(turn.prompt).toContain(`Worktree: ${attempt.worktree}`);
        expect(turn.prompt).toContain('A: {"branch":"polaris/A","head":"head","commits":');
        const withheld = protectedSource && covered;

        for (const text of details) expect(turn.prompt.includes(text)).toBe(hasText && !withheld);

        if (withheld) {
          expect(turn.prompt).toContain(
            '"attemptId":"a1","detailsWithheld":true,"state":"accepted","mergedHead":"head"'
          );
        } else if (hasText) {
          expect(turn.prompt).toContain(`A: ${JSON.stringify(claim)}`);
        }

        expect((yield* graphNow).attempts[0]?.claim?.summary).toBe(hasText ? details[0]! : "");
      })
    );

    await world(file).run(
      Effect.gen(function* () {
        const store = yield* EventStore;
        expect(store.memoryPrivacy.exposed(recipient)).toBe(fenced);
        expect(store.memoryPrivacy.allowsTarget(yield* store.model, direct(recipient))).toBe(
          !fenced
        );
      })
    );
  }
);

const priorQuestion = "Routine question from the earlier attempt";

const priorNote = "Routine note from the earlier attempt";

const ownerAnswer = "Owner answer for the next attempt";

const reviewReason = "Review asks for one more check";

const writeEarlierLogbook = Effect.fnUntraced(function* () {
  const graphs = yield* Constellations;
  const first = (yield* graphNow).attempts[0]!;
  yield* graphs.command(
    worker,
    CommandId.make("ask"),
    C.WorkerAsk.make({
      constellationId: CID,
      attemptId: first.id,
      question: new ConstellationQuestion({
        id: "q1",
        to: "lead",
        text: priorQuestion,
        blocking: false,
      }),
    })
  );
  yield* graphs.command(
    user,
    CommandId.make("answer"),
    C.Answer.make({
      constellationId: CID,
      action: AnswerAction.cases.Question.make({
        attemptId: first.id,
        questionId: "q1",
        text: ownerAnswer,
      }),
    })
  );
  yield* graphs.command(
    worker,
    CommandId.make("note"),
    C.Note.make({ constellationId: CID, taskId: A, text: priorNote })
  );
});

const startRetry = Effect.fnUntraced(function* (value: Claim) {
  const a = yield* claimA(value);
  const graphs = yield* Constellations;
  yield* graphs.command(
    lead,
    CommandId.make("send-back"),
    C.Review.make({
      constellationId: CID,
      attemptId: a.id,
      revision: a.revision,
      action: ReviewAction.cases.SendBack.make({
        reason: reviewReason,
        worker: WorkerPlacement.cases.Existing.make({ sessionId: STANDALONE }),
      }),
    })
  );
  const graph = yield* graphNow;
  yield* startAttempt(graph, graph.attempts.at(-1)!);
});

test.each([
  { mode: "private retry", source: WORKER, covered: false },
  { mode: "shared retry from a fenced Worker", source: WORKER, covered: true },
  { mode: "shared retry with fenced Lead feedback", source: LEAD, covered: true },
])("earlier Attempt startup: $mode", async ({ source, covered }) => {
  const w = sendbackWorld(":memory:", false);
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      yield* privacySetup(source, covered ? STANDALONE : undefined);
      yield* writeEarlierLogbook();
      yield* startRetry(claim);

      const prompt = w.prompts[0]!;
      expect(prompt).toContain('Sent-back Claim:\n{"branch":"polaris/A","head":"head"');
      expect(prompt).toContain("asks lead (questionId q1)");
      expect(prompt).toContain("worker · note");
      expect(prompt).toContain(`answers q1\n    > ${ownerAnswer}`);
      expect(prompt).toContain("lead · sent back");

      for (const text of [priorQuestion, priorNote, details[0]!])
        expect(prompt.includes(text)).toBe(!(covered && source === WORKER));
      expect(prompt.includes(reviewReason)).toBe(!(covered && source === LEAD));
      expect((yield* EventStore).memoryPrivacy.exposed(STANDALONE)).toBe(!covered);
    })
  );
});

test.each([false, true])(
  "only text selected into the bounded Logbook digest fences the retry (%s clipped)",
  async (clipped) => {
    const w = sendbackWorld(":memory:", false);
    await w.run(
      Effect.gen(function* () {
        yield* setup();
        yield* privacySetup(WORKER);
        const graphs = yield* Constellations;
        yield* graphs.command(
          worker,
          CommandId.make("earlier-note"),
          C.Note.make({ constellationId: CID, taskId: A, text: priorNote })
        );

        if (clipped)
          for (let i = 0; i < 20; i++)
            yield* graphs.command(
              user,
              CommandId.make(`owner-note:${i}`),
              C.Note.make({
                constellationId: CID,
                taskId: A,
                text: `Owner note ${i + 1}`,
              })
            );

        yield* startRetry(report(undefined, undefined, ""));
        const prompt = w.prompts[0]!;
        expect(prompt.includes(priorNote)).toBe(!clipped);
        expect(prompt).toContain(`    > ${clipped ? "Owner note 20" : reviewReason}`);
        expect((yield* EventStore).memoryPrivacy.exposed(STANDALONE)).toBe(!clipped);
      })
    );
  }
);

const assignment = new TaskDefinition({
  id: B,
  kind: "task",
  title: "Catalog notes",
  brief: "Compare the two indexes",
  criteria: ["Check ordering"],
  area: ["catalog/index.ts"],
});

const declareAssignment = Effect.fnUntraced(function* (author: string) {
  const graphs = yield* Constellations;

  if (author !== "proposal") {
    yield* graphs.command(
      author === "lead" ? lead : user,
      CommandId.make("add"),
      C.Plan.make({
        constellationId: CID,
        operations: [PlanOperation.cases.Add.make({ task: assignment })],
      })
    );

    return;
  }

  const first = (yield* graphNow).attempts[0]!;
  yield* graphs.command(
    worker,
    CommandId.make("propose"),
    C.WorkerPropose.make({ constellationId: CID, attemptId: first.id, task: assignment })
  );
  const record = (yield* (yield* EventStore).model).constellations.get(CID)!;
  yield* graphs.command(
    user,
    CommandId.make("accept-proposal"),
    C.Answer.make({
      constellationId: CID,
      action: AnswerAction.cases.Proposal.make({
        proposalId: [...record.proposals.keys()][0]!,
        accept: true,
        reason: "",
      }),
    })
  );
});

test.each([
  { author: "lead", covered: true },
  { author: "proposal", covered: true },
  { author: "proposal", covered: false },
  { author: "user", covered: true },
])(
  "$author Task description after a handover to a reused Worker (covered=$covered)",
  async ({ author, covered }) => {
    const w = world();
    await w.run(
      Effect.gen(function* () {
        yield* setup();
        yield* send(STANDALONE, "Previous assignment");
        yield* finish(STANDALONE);
        const store = yield* EventStore;
        yield* declareAssignment(author);
        const before = yield* graphNow;
        const attempt = draft(B, "b1", STANDALONE);
        const nextLead = SessionId.make("new-lead");
        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.SessionCreated.make({ session: session(nextLead) }),
              ConstellationEvent.cases.LeadChanged.make({
                constellationId: CID,
                revision: before.revision + 1,
                from: LEAD,
                to: nextLead,
                summary: "",
              }),
            ]),
        });
        yield* (yield* Constellations).command(
          { kind: "session", sessionId: nextLead },
          CommandId.make("edit"),
          C.Plan.make({
            constellationId: CID,
            operations: [
              PlanOperation.cases.Edit.make({
                taskId: B,
                revision: 0,
                task: { criteria: [...assignment.criteria, "Check pagination"] },
              }),
            ],
          })
        );
        yield* store.commit({
          commandId: null,
          decide: (model) =>
            Effect.succeed([
              ConstellationEvent.cases.AttemptStarted.make({
                constellationId: CID,
                revision: model.constellations.get(CID)!.graph.revision + 1,
                attempt,
              }),
            ]),
        });
        yield* privacySetup(
          author === "proposal" ? WORKER : LEAD,
          covered ? STANDALONE : undefined
        );
        yield* startAttempt(yield* graphNow, attempt);
        const prompt = w.prompts[0]!;
        const admitted = author === "user" || !covered;
        const recipient = (yield* store.model).sessions.get(STANDALONE)!;

        for (const text of [
          assignment.title,
          assignment.brief,
          ...assignment.criteria,
          ...assignment.area,
        ])
          expect(prompt.includes(text)).toBe(admitted);
        expect(recipient.session.title.includes(assignment.title)).toBe(admitted);
        expect(prompt).toContain("Check pagination");
        expect(prompt).toContain(`Attempt: ${attempt.id}`);
        expect(recipient.turns.at(-1)?.prompt).toBe(prompt);
        expect(store.memoryPrivacy.exposed(STANDALONE)).toBe(!covered);
      })
    );
  }
);
