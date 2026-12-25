/** A quiet Lead's own Harness question reaches its Navigator while the Turn waits (ENG-1375). */
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  ApprovalDecision,
  ApprovalQuestion,
  ApprovalRequest,
  attentionRequests,
  DomainEvent,
  MessageTarget,
  navigatedLead,
  PersonId,
  RequestId,
  type SessionState,
  Share,
  ShareId,
  SharePerson,
  ShareTarget,
  SHARE_ROLE_GRANTS,
  Turn,
} from "@polaris/protocol";
import { Effect, Struct } from "effect";
import { decideSession } from "../../engine/session.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationDelivery } from "../delivery/index.ts";
import { awaitDelivery, wait, world } from "../delivery/testing.ts";
import { advance, kickoff, lead, message, now, watches } from "../delivery/watchReview.testing.ts";
import { CID } from "../../engine/constellation.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { newTurn } from "../delivery/turns.ts";
import { QUESTION_FALLBACK_MS } from "./harnessQuestion.ts";
import { LEAD, NAV } from "./navigator.testing.ts";

const opens = Effect.fnUntraced(function* (fields: Partial<ApprovalRequest> = {}) {
  const store = yield* EventStore;
  const turn = (yield* store.model).sessions.get(LEAD)?.turns.at(-1);

  if (turn === undefined) throw new Error("No Lead Turn");

  const request = new ApprovalRequest({
    id: RequestId.make("which-bucket"),
    sessionId: LEAD,
    turnId: turn.id,
    kind: "question",
    subagentId: null,
    title: "Which bucket?",
    detail: null,
    options: ["staging"],
    questions: [
      new ApprovalQuestion({
        header: "Bucket",
        question: "Which bucket holds the export?",
        options: [
          { label: "staging", description: null },
          { label: "production", description: null },
        ],
        multiSelect: false,
      }),
    ],
    placeholder: null,
    expiresAt: null,
    callId: null,
    openedAt: yield* now,
    ...fields,
  });

  yield* store.commit({
    commandId: null,
    decide: () => Effect.succeed([DomainEvent.cases.ApprovalRequested.make({ request })]),
  });
});

const told = (w: ReturnType<typeof world>) => watches(w).map(({ prompt }) => prompt);

test("a question the Lead's Harness opens wakes the Navigator once and at once, with its options", async () => {
  const w = world(":memory:", { canSteer: false });
  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* opens();
      yield* awaitDelivery();
      yield* advance(0);

      expect(told(w)).toHaveLength(1);
      expect(told(w)[0]).toContain("Which bucket holds the export?");
      expect(told(w)[0]).toContain("- production");
      expect(told(w)[0]).toContain("only the user can answer it");
    })
  );
});

const navigatorIs = (state: SessionState) =>
  Effect.flatMap(EventStore, (store) =>
    store.commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.SessionStateChanged.make({ sessionId: NAV, state, reason: null }),
        ]),
    })
  );

/** The Lead's questions that every Client shows in Needs You, by title. */
const needsUser = Effect.map(
  Effect.flatMap(EventStore, (store) => store.model),
  ({ constellations, sessions }) => {
    const graph = constellations.get(CID)!.graph;
    const { session, pending } = sessions.get(LEAD)!;

    return attentionRequests({
      session,
      pendingApprovals: [...pending.values()],
      quietLead: navigatedLead(graph, graph.settings.navigator === true) === LEAD,
    }).map(({ title }) => title);
  }
);

test.each(["dormant", "failed", "limited", "archived"] as const)(
  "a question opened while the Navigator is %s is in the user's Needs You at once (ENG-1778)",
  async (state) => {
    const w = world(":memory:", { canSteer: false });
    await w.run(
      Effect.gen(function* () {
        yield* kickoff;
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();
        yield* navigatorIs(state);
        yield* opens();
        yield* relayed(1);
        yield* opens({ id: RequestId.make("second"), title: "Ship it?", questions: [] });
        yield* relayed(2);
        yield* handedOver(2);

        expect(yield* needsUser).toEqual(["Which bucket?", "Ship it?"]);
        expect(yield* askedTimes).toBe(4);
      })
    );
  }
);

const handedOver = (count: number) =>
  Effect.flatMap(EventStore, (store) =>
    wait(() =>
      Effect.map(
        store.model,
        ({ sessions }) =>
          [...sessions.get(LEAD)!.pending.values()].filter(({ forUser }) => forUser === true)
            .length === count
      )
    )
  );

/** How often the Lead's questions were recorded: once as asked, once more when handed over. */
const askedTimes = Effect.gen(function* () {
  const store = yield* EventStore;
  const { sequence } = yield* store.model;

  const rows = yield* store.readEvents({
    after: 0,
    upTo: sequence,
    sessionId: LEAD,
    eventTypes: ["ApprovalRequested"],
  });

  return rows.length;
});

/** The Navigator is in a Turn of its own that takes no steer, so a Watch waits for it to end. */
const navigatorBusy = Effect.flatMap(EventStore, (store) =>
  store.commit({
    commandId: null,
    decide: (model) =>
      Effect.succeed(
        decideSession(model.sessions.get(NAV), {
          type: "turn.send",
          turn: newTurn(model.sessions.get(NAV)!.session, "Look into it", "2026-01-01T00:00:00Z"),
        }).events
      ),
  })
);

test("a question a busy Navigator doesn't take within a minute becomes the user's", async () => {
  const w = world(":memory:", { canSteer: false });
  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* navigatorBusy;
      yield* opens();
      yield* relayed(1);
      yield* advance(QUESTION_FALLBACK_MS - 1);
      expect(yield* needsUser).toEqual([]);

      yield* advance(1);
      expect(yield* needsUser).toEqual(["Which bucket?"]);
      expect(told(w)).toEqual([]);

      // The Navigator still hears of it, and that the user has it.
      yield* navigatorDone;
      yield* advance(0);
      expect(told(w)).toHaveLength(1);
      expect(told(w)[0]).toContain("Which bucket holds the export?");
      expect(told(w)[0]).toContain("Polaris put it in the user's Needs You");
      expect(told(w)[0]).not.toContain("The user got no notification");
    })
  );
});

const navigatorDone = Effect.flatMap(EventStore, (store) =>
  store.commit({
    commandId: null,
    decide: (model) => {
      const turn = model.sessions.get(NAV)!.turns.find(({ status }) => status === "working")!;

      return Effect.succeed([
        DomainEvent.cases.TurnEnded.make({
          turn: new Turn(
            Struct.assign(turn, { status: "completed" as const, endedAt: "2026-01-01T00:01:00Z" })
          ),
        }),
        DomainEvent.cases.SessionStateChanged.make({ sessionId: NAV, state: "idle", reason: null }),
      ]);
    },
  })
);

test("a question the Navigator took stays with it, until the Navigator goes away", async () => {
  const w = world(":memory:", { canSteer: false });
  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* opens();
      yield* awaitDelivery();
      yield* advance(QUESTION_FALLBACK_MS * 2);
      expect(told(w)).toHaveLength(1);
      expect(yield* needsUser).toEqual([]);

      yield* navigatorIs("failed");
      yield* handedOver(1);
      expect(yield* needsUser).toEqual(["Which bucket?"]);
    })
  );
});

test("a question opened before the Daemon started is told at startup", async () => {
  const w = world(":memory:", { canSteer: false });
  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      yield* opens();
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* awaitDelivery();
      yield* advance(2_000);
      expect(told(w)).toHaveLength(1);
      expect(told(w)[0]).toContain("Which bucket holds the export?");
    })
  );
});

test("a request that already notifies the user is not also sent to the Navigator", async () => {
  const w = world(":memory:", { canSteer: false });
  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* opens({ kind: "command" });
      yield* awaitDelivery();
      yield* advance(2_000);
      expect(told(w)).toEqual([]);
    })
  );
});

const REQUEST = RequestId.make("which-bucket");

const settles = {
  answered: DomainEvent.cases.ApprovalResolved.make({
    sessionId: LEAD,
    requestId: REQUEST,
    decision: ApprovalDecision.cases.Answer.make({ text: "staging" }),
    resolvedBy: "desktop",
  }),
  withdrawn: DomainEvent.cases.ApprovalWithdrawn.make({
    sessionId: LEAD,
    requestId: REQUEST,
    withdrawnBy: "harness",
    reason: "The Turn moved on",
  }),
};

const settle = (how: keyof typeof settles) =>
  Effect.flatMap(EventStore, (store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed([settles[how]]) })
  );

const owedIn = (store: EventStore["Service"]) =>
  Effect.map(store.model, (model) => [
    ...(model.constellations.get(CID)?.watch?.signals.values() ?? []),
  ]);

const owed = Effect.flatMap(EventStore, owedIn);

const relayed = (count: number) =>
  Effect.flatMap(EventStore, (store) =>
    wait(() => Effect.map(owedIn(store), (signals) => signals.length === count))
  );

test.each(["answered", "withdrawn"] as const)(
  "a question %s before the Watch goes out never reaches the Navigator",
  async (how) => {
    const w = world(":memory:", { canSteer: false });
    await w.run(
      Effect.gen(function* () {
        yield* kickoff;
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();
        yield* navigatorBusy;
        yield* opens();
        yield* relayed(1);

        yield* settle(how);
        yield* navigatorDone;
        yield* advance(2_000);
        expect(told(w)).toEqual([]);

        // What the Lead says itself still arrives, without the settled question.
        yield* message(lead, MessageTarget.cases.Navigator.make({}), "Bucket chosen.");
        yield* awaitDelivery();
        yield* advance(2_000);
        expect(told(w)).toHaveLength(1);
        expect(told(w)[0]).toContain("Bucket chosen.");
        expect(told(w)[0]).not.toContain("Which bucket holds the export?");
      })
    );
  }
);

test("a question answered before a restart stays settled, and one still open stays owed", async () => {
  const dir = newTempDir("harness-question-");
  const file = join(dir, "s.sqlite");

  try {
    await world(file, { canSteer: false }).run(
      Effect.gen(function* () {
        yield* kickoff;
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();
        yield* navigatorBusy;
        yield* opens();
        yield* opens({ id: RequestId.make("still-open"), title: "Still open?", questions: [] });
        yield* relayed(2);
        yield* settle("answered");
        expect(yield* owed).toHaveLength(1);
      })
    );

    const reloaded = await world(file, { canSteer: false }).run(owed);
    expect(reloaded.map(({ requestId }) => requestId)).toEqual([RequestId.make("still-open")]);
  } finally {
    removeTempDir(dir);
  }
});

const navigatorShare = new Share({
  id: ShareId.make("nav-share"),
  target: ShareTarget.cases.Session.make({ sessionId: NAV }),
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
  createdAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2099-01-01T00:00:00.000Z",
  revokedAt: null,
});

test.each([
  { said: "a Harness question", shared: true },
  { said: "a Harness question", shared: false },
  { said: "a message", shared: true },
  { said: "a message", shared: false },
])(
  "$said from a Lead that read private memory is withheld from a shared Navigator, or fences it (shared: $shared)",
  async ({ said, shared }) => {
    const w = world(":memory:", { canSteer: false });
    const asks = said === "a Harness question";
    const body = asks ? "Which bucket holds the export?" : "The export is in staging.";

    await w.run(
      Effect.gen(function* () {
        yield* kickoff;
        const { memoryPrivacy } = yield* EventStore;
        memoryPrivacy.bindShares(Effect.succeed([]));
        yield* memoryPrivacy.serialize(memoryPrivacy.recordExposure(LEAD));
        memoryPrivacy.bindShares(Effect.succeed(shared ? [navigatorShare] : []));
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();

        if (asks) yield* opens();
        else yield* message(lead, MessageTarget.cases.Navigator.make({}), body);
        yield* awaitDelivery();
        yield* advance(2_000);

        expect(told(w)).toHaveLength(1);
        expect(told(w)[0]!.includes(body)).toBe(!shared);
        expect(told(w)[0]!.includes("Private Worker text withheld.")).toBe(shared);
        expect(told(w)[0]!.includes("only the user can answer it")).toBe(asks);
        expect(memoryPrivacy.exposed(NAV)).toBe(!shared);
      })
    );
  }
);
