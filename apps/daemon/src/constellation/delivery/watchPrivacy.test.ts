import { expect, test } from "bun:test";
import {
  AnswerAction,
  AttemptId,
  ConstellationQuestion,
  DomainEvent,
  PersonId,
  SessionId,
  Share,
  ShareId,
  SharePerson,
  ShareTarget,
  SHARE_ROLE_GRANTS,
  TurnTrigger,
  watchTriggered,
} from "@polaris/protocol";
import { Effect, Exit } from "effect";
import { TestClock } from "effect/testing";
import { AT, B, C, CID, HOST, report, task } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { Constellations } from "../service.ts";
import { ConstellationOwner } from "../runtime.ts";
import { ConstellationDelivery } from "./index.ts";
import {
  finish,
  send,
  session,
  setup,
  signal,
  STANDALONE,
  wait,
  world,
  WORKER,
} from "./testing.ts";
import { commandId, LEAD, leadEnds, NAV, navigated, record, user } from "./watch.testing.ts";
import { NAVIGATOR_DIGEST_CEILING_MS } from "./watch.ts";
import { deliverWatch } from "./watchTurn.ts";

const attachStandalone = Effect.gen(function* () {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: (model) =>
      Effect.succeed([
        DomainEvent.cases.NavigatorAttached.make({
          constellationId: CID,
          revision: model.constellations.get(CID)!.graph.revision + 1,
          sessionId: STANDALONE,
        }),
      ]),
  });
});

test("Watch replays a Claim's head without fencing the Navigator for unrendered Worker details", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const store = yield* EventStore;
      yield* attachStandalone;
      const privacy = store.memoryPrivacy;
      privacy.bindShares(Effect.succeed([]));
      yield* privacy.serialize(privacy.recordExposure(WORKER));
      yield* (yield* Constellations).command(
        { kind: "session", sessionId: WORKER },
        commandId(),
        C.WorkerClaim.make({
          constellationId: CID,
          attemptId: AttemptId.make("a1"),
          claim: report(undefined, "head", "\nAdditional context"),
        })
      );
      const lead = (yield* record).graph.leadSessionId;
      yield* send(lead);
      yield* finish(lead);
      // A routine Lead Turn waits out the digest ceiling from its end.
      yield* TestClock.setTime(Date.parse(AT) + NAVIGATOR_DIGEST_CEILING_MS);
      yield* deliverWatch(CID, undefined).pipe(Effect.provideService(ConstellationOwner, HOST));
      expect(w.prompts[0]).toContain("A: claimed head");
      expect(w.prompts[0]).not.toContain("Additional context");
      expect(privacy.exposed(STANDALONE)).toBe(false);
    })
  );
});

test("a Lead digest Turn carries the ConstellationDigest trigger", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* (yield* Constellations).command(
        { kind: "session", sessionId: WORKER },
        commandId(),
        C.WorkerClaim.make({
          constellationId: CID,
          attemptId: AttemptId.make("a1"),
          claim: report(),
        })
      );
      yield* delivery.flush();
      yield* TestClock.adjust(2000);
      yield* wait(() => Effect.succeed(w.turns.length === 1));
      expect(w.turns[0]!.trigger).toEqual(
        TurnTrigger.cases.ConstellationDigest.make({ constellationId: CID })
      );
    })
  );
});

const RECIPIENT = SessionId.make("replacement-navigator");

const replaceNavigator = Effect.gen(function* () {
  const store = yield* EventStore;
  const { graph } = yield* record;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.SessionCreated.make({ session: session(RECIPIENT) }),
        DomainEvent.cases.NavigatorReleased.make({
          constellationId: CID,
          revision: graph.revision + 1,
          sessionId: NAV,
          reason: "completed",
        }),
        DomainEvent.cases.NavigatorAttached.make({
          constellationId: CID,
          revision: graph.revision + 2,
          sessionId: RECIPIENT,
        }),
      ]),
  });
});

const shareForNavigator = (sessionId: SessionId) =>
  new Share({
    id: ShareId.make("nav-share"),
    target: ShareTarget.cases.Session.make({ sessionId }),
    issuer: "https://example.com",
    person: new SharePerson({
      id: PersonId.make("nav-guest"),
      login: "guest",
      name: "Guest",
      avatarUrl: null,
      commitEmail: null,
    }),
    role: "commenter",
    grant: SHARE_ROLE_GRANTS.commenter,
    createdAt: AT,
    expiresAt: "2099-01-01T00:00:00.000Z",
    revokedAt: null,
  });

const directNavigatorShare = shareForNavigator(RECIPIENT);

test.each([
  { route: "turn", shared: false },
  { route: "steer", shared: false },
  { route: "turn", shared: true },
  { route: "steer", shared: true },
])(
  "a private Lead reply via $route fences or refuses a Navigator (shared: $shared)",
  async ({ route, shared }) => {
    const w = world();
    const reply = "A private Lead reply";
    await w.run(
      Effect.gen(function* () {
        yield* navigated;
        yield* replaceNavigator;
        const store = yield* EventStore;
        const { memoryPrivacy } = store;
        memoryPrivacy.bindShares(Effect.succeed(shared ? [directNavigatorShare] : []));
        yield* memoryPrivacy.serialize(memoryPrivacy.recordExposure(LEAD));

        if (route === "steer") {
          yield* send(RECIPIENT, "Working already");
          yield* signal(RECIPIENT, { type: "harness.opened" });
        }

        const ended = yield* leadEnds(reply);
        yield* TestClock.adjust(NAVIGATOR_DIGEST_CEILING_MS);

        const outcome = yield* Effect.exit(
          deliverWatch(CID, undefined).pipe(Effect.provideService(ConstellationOwner, HOST))
        );

        const delivered =
          route === "steer"
            ? w.steers[0]
            : w.turns.find((turn) => turn.sessionId === RECIPIENT && watchTriggered(turn.trigger))
                ?.prompt;

        if (shared) {
          expect(Exit.isFailure(outcome)).toBe(true);
          expect(delivered).toBeUndefined();
          expect((yield* record).watch?.watched.has(ended)).toBe(false);
        } else {
          expect(delivered).toContain(reply);
          expect((yield* record).watch?.watched.has(ended)).toBe(true);
          expect(memoryPrivacy.allowsTarget(yield* store.model, directNavigatorShare.target)).toBe(
            false
          );
        }

        expect(memoryPrivacy.exposed(RECIPIENT)).toBe(!shared);
      })
    );
  }
);

test.each([
  { author: "lead", exposed: true, shared: true },
  { author: "lead", exposed: true, shared: false },
  { author: "lead", exposed: false, shared: true },
  { author: "user", exposed: true, shared: true },
] as const)(
  "a $author decline in status and Watch (exposed: $exposed, shared: $shared)",
  async (c) => {
    const w = world();
    const reason = "Use the existing column order";
    const withheld = c.author === "lead" && c.exposed && c.shared;
    await w.run(
      Effect.gen(function* () {
        yield* setup();
        yield* attachStandalone;
        const { memoryPrivacy } = yield* EventStore;
        const graphs = yield* Constellations;
        const { graph } = yield* record;
        const lead = { kind: "session", sessionId: graph.leadSessionId } as const;
        const navigator = { kind: "session", sessionId: STANDALONE } as const;
        const worker = { kind: "session", sessionId: WORKER } as const;
        const attemptId = AttemptId.make("a1");
        memoryPrivacy.bindShares(Effect.succeed(c.shared ? [shareForNavigator(STANDALONE)] : []));

        if (c.exposed) yield* memoryPrivacy.serialize(memoryPrivacy.recordExposure(lead.sessionId));

        const proposed = yield* graphs.command(
          worker,
          commandId(),
          C.WorkerPropose.make({ constellationId: CID, attemptId, task: task(B) })
        );

        const declined = yield* graphs.command(
          c.author === "user" ? user : lead,
          commandId(),
          C.Answer.make({
            constellationId: CID,
            action: AnswerAction.cases.Proposal.make({
              proposalId: proposed.proposals[0]!.proposalId,
              accept: false,
              reason,
            }),
          })
        );

        expect(declined.proposals).toEqual([]);
        yield* graphs.command(
          worker,
          commandId(),
          C.WorkerAsk.make({
            constellationId: CID,
            attemptId,
            question: new ConstellationQuestion({
              id: "base",
              text: "Which branch?",
              to: "user",
              blocking: true,
            }),
          })
        );
        yield* deliverWatch(CID, undefined).pipe(Effect.provideService(ConstellationOwner, HOST));

        const turn = w.turns.find(
          (turn) => turn.sessionId === STANDALONE && watchTriggered(turn.trigger)
        );

        expect(turn?.trigger).toMatchObject({ leadTurnIds: [] });
        expect(memoryPrivacy.exposed(STANDALONE)).toBe(
          c.author === "lead" && c.exposed && !c.shared
        );

        const view = { since: graph.revision };
        const status = yield* graphs.status(navigator, CID, false, view);
        const owner = yield* graphs.status(user, CID, false, view);
        expect(owner.summary).toContain(`Proposal declined: "${reason}".`);

        for (const text of [turn?.prompt, status.summary]) {
          expect(text).toContain(
            withheld
              ? "Proposal declined: Private Worker text withheld."
              : `Proposal declined: "${reason}".`
          );

          if (withheld) expect(text).not.toContain(reason);
        }
      })
    );
  }
);
