import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  AnswerAction,
  AttemptId,
  CommandId,
  ConstellationEvent,
  ConstellationQuestion,
  ConstellationSettings,
  DomainEvent,
  MessageTarget,
  PersonId,
  PlanOperation,
  SessionId,
  SetConstellationStateAction,
  Share,
  ShareId,
  SharePerson,
  ShareTarget,
  SHARE_ROLE_GRANTS,
  TurnItem,
  TurnTrigger,
  WorkerPlacement,
  Workspace,
  watchTriggered,
} from "@polaris/protocol";
import { Clock, Effect, Exit, Predicate } from "effect";
import { TestClock } from "effect/testing";
import { A, AT, C, CID, B, HOST, WS, report, task } from "../../engine/constellation.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { GraphDecision } from "../decision.ts";
import { navigatorLeadId } from "../navigator/index.ts";
import { Constellations } from "../service.ts";
import { ConstellationOwner } from "../runtime.ts";
import { ConstellationDelivery } from "./index.ts";
import { journalContext } from "./journal.ts";
import { deliverWatch } from "./watchTurn.ts";
import {
  finish,
  send,
  session,
  setup,
  signal,
  wait,
  world,
  WORKER,
  STANDALONE,
} from "./testing.ts";

const NAV = SessionId.make("navigator");

const LEAD = navigatorLeadId(CID);

const user = { kind: "user" as const };

const commandId = () => CommandId.make(crypto.randomUUID());

/** The Clock's time, as the graph's commands read it. */
const clock = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString());

/** A Constellation the Navigator started: its Lead is working on the brief. */
const navigated = Effect.gen(function* () {
  // Session commits read the wall clock; start the Clock the graph reads beside it.
  yield* TestClock.setTime(Date.now());
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: new Workspace({
            id: WS,
            path: "/tmp",
            name: "test",
            isGitRepo: true,
            worktreeRoot: "/tmp/trees",
            hidden: false,
            registeredAt: AT,
          }),
        }),
        ...[NAV, WORKER].map((id) =>
          DomainEvent.cases.SessionCreated.make({ session: session(id) })
        ),
      ]),
  });
  yield* (yield* Constellations).command(
    { kind: "session", sessionId: NAV },
    commandId(),
    C.Plan.make({
      constellationId: CID,
      start: {
        workspaceId: WS,
        name: "Build",
        leadSessionId: NAV,
        settings: new ConstellationSettings({ navigator: true }),
      },
      operations: [],
    })
  );
});

/** The Lead's working Turn says `text` and ends. */
const leadEnds = Effect.fnUntraced(function* (text: string) {
  const store = yield* EventStore;
  const turn = (yield* store.model).sessions.get(LEAD)!.turns.find((t) => t.status === "working")!;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: LEAD,
          turnId: turn.id,
          subagentId: null,
          item: TurnItem.cases.AssistantMessage.make({ id: crypto.randomUUID(), text }),
        }),
      ]),
  });
  yield* finish(LEAD, "completed", yield* clock);

  return turn.id;
});

const leadTurn = Effect.fnUntraced(function* (text: string) {
  yield* send(LEAD, "Continue");

  return yield* leadEnds(text);
});

/** The Navigator's message to the Lead, as its tool will commit it. */
const navigatorTells = Effect.fnUntraced(function* (text: string) {
  const store = yield* EventStore;
  const at = yield* clock;
  yield* store.commit({
    commandId: null,
    decide: (model) => {
      const d = new GraphDecision(
        model.constellations.get(CID)!,
        journalContext(model.constellations.get(CID)!, at)
      );

      const fields = d.fields();
      d.emit(
        ConstellationEvent.cases.OperatorMessageSent.make({
          ...fields,
          id: `${CID}:${fields.revision}:message`,
          authority: "conversation",
          target: MessageTarget.cases.Lead.make({}),
          text,
          questionId: null,
          actor: null,
          by: "navigator",
        })
      );

      return Effect.succeed(d.events);
    },
  });
});

const watchTurns = (w: ReturnType<typeof world>) =>
  w.turns.filter((t) => t.sessionId === NAV && watchTriggered(t.trigger));

const leadTurns = (w: ReturnType<typeof world>) => w.turns.filter((t) => t.sessionId === LEAD);

const record = Effect.gen(function* () {
  return (yield* (yield* EventStore).model).constellations.get(CID)!;
});

/** The first watch, delivered and ended, so a test starts from a Navigator that has caught up. */
const caughtUp = Effect.fnUntraced(function* (w: ReturnType<typeof world>) {
  yield* navigated;
  const delivery = yield* ConstellationDelivery;
  yield* delivery.start();
  yield* leadEnds("Planned.");
  yield* delivery.flush();
  yield* TestClock.adjust(2000);
  yield* wait(() => Effect.succeed(watchTurns(w).length === 1));
  yield* finish(NAV, "completed", yield* clock);
  yield* delivery.flush();

  return delivery;
});

test("several Lead Turns that end inside the window reach the Navigator as one Watch Turn", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      const attached = (yield* record).watch!.revision;
      const first = yield* leadEnds("I planned three Tasks.");
      yield* delivery.flush();
      yield* TestClock.adjust(1500);
      // A second Turn ending inside the window restarts the debounce.
      const second = yield* leadTurn("Which database should the importer use?");
      yield* delivery.flush();
      yield* TestClock.adjust(1999);
      expect(watchTurns(w)).toHaveLength(0);
      yield* TestClock.adjust(1);
      yield* wait(() => Effect.succeed(watchTurns(w).length === 1));
      const turn = watchTurns(w)[0]!;

      expect(turn.trigger).toEqual(
        TurnTrigger.cases.WatchTurn.make({
          constellationId: CID,
          leadTurnIds: [first, second],
          sinceRevision: attached,
        })
      );
      expect(turn.prompt).toContain("the Lead ended 2 Turns");
      expect(turn.prompt).toContain(
        "The Lead's last message:\nWhich database should the importer use?"
      );
      expect(turn.prompt).toContain(`changes since revision ${attached}`);
      expect(turn.prompt).not.toContain("I planned three Tasks.");

      const watched = (yield* (yield* EventStore).readConstellationEvents({
        constellationId: CID,
        after: 0,
        upTo: Number.MAX_SAFE_INTEGER,
      })).flatMap((e) => (Predicate.isTagged(e.event, "NavigatorWatched") ? [e.event] : []));

      expect(watched).toHaveLength(1);
      expect(watched[0]).toMatchObject({
        navigatorSessionId: NAV,
        turnId: turn.id,
        leadTurnIds: [first, second],
        steered: false,
      });
      yield* delivery.flush();
      yield* TestClock.adjust(60000);
      expect(watchTurns(w)).toHaveLength(1);
      expect(yield* delivery.pendingTimers).toBe(0);
    })
  );
});

test("a working Navigator hears the Lead's Turn inside its own, recorded as steered", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* send(NAV, "What is the Lead doing?");
      yield* signal(NAV, { type: "harness.opened" });
      const working = (yield* (yield* EventStore).model).sessions.get(NAV)!.turns.at(-1)!;
      const ended = yield* leadEnds("Dispatched A.");
      yield* delivery.flush();
      yield* TestClock.adjust(2000);
      yield* wait(() => Effect.succeed(w.steers.length === 1));
      expect(w.steers[0]).toContain("This update arrived during your Turn.");
      expect(w.steers[0]).toContain("The Lead's last message:\nDispatched A.");
      expect(watchTurns(w)).toHaveLength(0);
      expect((yield* record).watch!.watched).toEqual(new Set([ended]));

      const watched = (yield* (yield* EventStore).readConstellationEvents({
        constellationId: CID,
        after: 0,
        upTo: Number.MAX_SAFE_INTEGER,
      })).findLast((e) => Predicate.isTagged(e.event, "NavigatorWatched"))?.event;

      expect(watched).toMatchObject({ turnId: working.id, steered: true });
    })
  );
});

const away = {
  Dormant: signal(NAV, { type: "daemon.recover", cause: "restart", at: AT }),
  "in Needs You": Effect.gen(function* () {
    yield* send(NAV, "Hold on");
    yield* signal(NAV, { type: "daemon.recover", cause: "restart", at: AT });
  }),
};

for (const [state, leave] of Object.entries(away))
  test(`a Navigator that is ${state} is not woken; it catches up with one Watch Turn when it returns`, async () => {
    const w = world(":memory:", { canSteer: false });
    await w.run(
      Effect.gen(function* () {
        yield* navigated;
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();
        yield* leave;
        const first = yield* leadEnds("Planned.");
        yield* delivery.flush();
        yield* TestClock.adjust(30000);
        const second = yield* leadTurn("Dispatched.");
        yield* delivery.flush();
        yield* TestClock.adjust(30000);
        expect(w.turns.filter((t) => t.sessionId === NAV)).toHaveLength(0);

        // The user comes back: their Turn runs first, then the one coalesced wake.
        yield* send(NAV, "Back");
        yield* delivery.flush();
        expect(watchTurns(w)).toHaveLength(0);
        yield* finish(NAV, "completed", yield* clock);
        yield* wait(() => Effect.succeed(watchTurns(w).length === 1));
        expect(watchTurns(w)[0]!.trigger).toMatchObject({ leadTurnIds: [first, second] });

        // A later return with nothing pending wakes no one.
        yield* finish(NAV, "completed", yield* clock);
        yield* send(NAV, "Thanks");
        yield* finish(NAV, "completed", yield* clock);
        yield* delivery.flush();
        yield* TestClock.adjust(60000);
        expect(watchTurns(w)).toHaveLength(1);
        expect(yield* delivery.pendingTimers).toBe(0);
      })
    );
  });

test("a released Navigator is never woken, even for a Lead Turn that ended before the release", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* leadEnds("Nothing left to do.");
      yield* delivery.flush();

      for (const action of [
        SetConstellationStateAction.cases.Resume.make({}),
        SetConstellationStateAction.cases.Complete.make({}),
      ])
        yield* (yield* Constellations).command(
          user,
          commandId(),
          C.SetState.make({ constellationId: CID, action })
        );
      expect((yield* record).graph.navigatorSessionId).toBeNull();
      yield* delivery.flush();
      yield* leadTurn("One more thing.");
      yield* delivery.flush();
      yield* TestClock.adjust(60000);
      expect(w.turns.filter((t) => t.sessionId === NAV)).toHaveLength(0);
      expect(yield* delivery.pendingTimers).toBe(0);
    })
  );
});

test("a restart re-derives the window from the log and delivers the Lead Turn that ended before it", async () => {
  const dir = newTempDir("watch-restart-");
  const file = join(dir, "state.sqlite");

  try {
    let ended = "";
    await world(file).run(
      Effect.gen(function* () {
        yield* navigated;
        yield* (yield* ConstellationDelivery).start();
        ended = yield* leadEnds("Planned before the restart.");
        yield* (yield* ConstellationDelivery).flush();
        yield* TestClock.adjust(1000);
      })
    );

    const restarted = world(file);
    await restarted.run(
      Effect.gen(function* () {
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();
        expect(watchTurns(restarted)).toHaveLength(0);
        yield* TestClock.adjust(2000);
        yield* wait(() => Effect.succeed(watchTurns(restarted).length === 1));
        expect(watchTurns(restarted)[0]!.trigger).toMatchObject({ leadTurnIds: [ended] });
        expect(watchTurns(restarted)[0]!.prompt).toContain("Planned before the restart.");
      })
    );
  } finally {
    removeTempDir(dir);
  }
});

/** The Navigator asks the Lead something and the Lead answers in the Turn it started. */
const exchange = Effect.fnUntraced(function* (
  w: ReturnType<typeof world>,
  question: string,
  reply: string
) {
  const before = leadTurns(w).length;
  yield* navigatorTells(question);
  yield* wait(() => Effect.succeed(leadTurns(w).length === before + 1));
  expect(leadTurns(w).at(-1)!.prompt).toContain(question);

  return yield* leadEnds(reply);
});

/** Waits out the window; the Watch Turns it delivered, each ended so the next can start. */
const settle = Effect.fnUntraced(function* (w: ReturnType<typeof world>) {
  const delivery = yield* ConstellationDelivery;
  const before = watchTurns(w).length;
  yield* delivery.flush();
  yield* TestClock.adjust(60000);
  yield* delivery.flush();
  const delivered = watchTurns(w).slice(before);

  if (delivered.length > 0) yield* finish(NAV, "completed", yield* clock);

  return delivered;
});

test("the Lead's reply to a Navigator question wakes the Navigator with the answer", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* caughtUp(w);
      const reply = yield* exchange(w, "Which database did the brief pick?", "Postgres.");
      const [watch] = yield* settle(w);

      expect(watch?.trigger).toMatchObject({ leadTurnIds: [reply] });
      expect(watch?.prompt).toContain("The Lead's last message:\nPostgres.");
      expect(watch?.prompt).toContain("tell the user only what needs them, with message_user.");
    })
  );
});

test.each([
  ["the graph changes", "plan"],
  ["the user speaks to the Lead", "user"],
] as const)(
  "the 4th Navigator-Lead exchange in a row that changes nothing wakes no one, until %s",
  async (_, reset) => {
    const w = world();
    await w.run(
      Effect.gen(function* () {
        const delivery = yield* caughtUp(w);

        for (const n of [1, 2, 3]) {
          const reply = yield* exchange(w, `Status ${n}?`, `Still going ${n}.`);
          expect((yield* settle(w)).map((t) => t.trigger)).toMatchObject([
            { leadTurnIds: [reply] },
          ]);
        }

        // The capped reply opens no window; the next Watch Turn, whatever opens it, covers it.
        const capped = yield* exchange(w, "Status 4?", "Still going 4.");
        expect(yield* settle(w)).toHaveLength(0);
        expect(yield* delivery.pendingTimers).toBe(0);

        if (reset === "plan")
          yield* (yield* Constellations).command(
            { kind: "session", sessionId: LEAD },
            commandId(),
            C.Plan.make({
              constellationId: CID,
              operations: [PlanOperation.cases.Add.make({ task: task(B) })],
            })
          );
        else {
          const noted = yield* leadTurn("Noted.");
          expect((yield* settle(w)).map((t) => t.trigger)).toMatchObject([
            { leadTurnIds: [capped, noted] },
          ]);
        }

        const reply = yield* exchange(w, "Status 5?", "Still going 5.");
        expect((yield* settle(w)).map((t) => t.trigger)).toMatchObject([
          { leadTurnIds: reset === "plan" ? [capped, reply] : [reply] },
        ]);
      })
    );
  }
);

test.each(["user", "lead"] as const)("a question-only Watch replays a %s title", async (author) => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      const delivery = yield* caughtUp(w);
      const { memoryPrivacy } = yield* EventStore;
      memoryPrivacy.bindShares(Effect.succeed([]));
      yield* memoryPrivacy.serialize(memoryPrivacy.recordExposure(LEAD));
      const graphs = yield* Constellations;
      yield* graphs.command(
        author === "user" ? user : { kind: "session", sessionId: LEAD },
        commandId(),
        C.Plan.make({
          constellationId: CID,
          operations: [PlanOperation.cases.Add.make({ task: task(A) })],
        })
      );
      yield* graphs.command(
        { kind: "session", sessionId: LEAD },
        commandId(),
        C.Dispatch.make({
          constellationId: CID,
          tasks: [
            { taskId: A, worker: WorkerPlacement.cases.Existing.make({ sessionId: WORKER }) },
          ],
        })
      );
      yield* delivery.flush();
      yield* TestClock.adjust(60000);
      // Graph changes alone arm nothing.
      expect(watchTurns(w)).toHaveLength(1);
      const leadBefore = leadTurns(w).length;
      yield* graphs.command(
        { kind: "session", sessionId: WORKER },
        commandId(),
        C.WorkerAsk.make({
          constellationId: CID,
          attemptId: AttemptId.make("a1"),
          question: new ConstellationQuestion({
            id: "base",
            text: "Which base branch?",
            to: "user",
            blocking: true,
          }),
        })
      );
      // Blocking: no debounce.
      yield* wait(() => Effect.succeed(watchTurns(w).length === 2));
      const turn = watchTurns(w)[1]!;
      expect(turn.prompt).toContain("A declared · A.");
      expect(memoryPrivacy.exposed(NAV)).toBe(author === "lead");
      expect(turn.trigger).toMatchObject({ leadTurnIds: [] });
      expect(turn.prompt).toContain("Build · a question for the user");
      expect(turn.prompt).toContain(
        "Questions waiting on the user:\nA asks (questionId base, blocking): Which base branch?"
      );
      yield* finish(NAV, "completed", yield* clock);
      yield* delivery.flush();
      yield* TestClock.adjust(60000);
      expect(watchTurns(w)).toHaveLength(2);
      expect(leadTurns(w)).toHaveLength(leadBefore);
    })
  );
});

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
        expect(owner.summary).toContain(`Proposal declined: ${reason}.`);

        for (const text of [turn?.prompt, status.summary]) {
          expect(text).toContain(
            withheld
              ? "Proposal declined: Private Worker text withheld."
              : `Proposal declined: ${reason}.`
          );

          if (withheld) expect(text).not.toContain(reason);
        }
      })
    );
  }
);
