/** A quiet Lead's own Harness question reaches its Navigator while the Turn waits (ENG-1375). */
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  ApprovalDecision,
  ApprovalQuestion,
  ApprovalRequest,
  DomainEvent,
  MessageTarget,
  PersonId,
  RequestId,
  type SessionState,
  Share,
  ShareId,
  SharePerson,
  ShareTarget,
  SHARE_ROLE_GRANTS,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationDelivery } from "../delivery/index.ts";
import { awaitDelivery, wait, world } from "../delivery/testing.ts";
import { advance, kickoff, lead, message, now, watches } from "../delivery/watchReview.testing.ts";
import { CID } from "../../engine/constellation.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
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

test("a question the Lead's Harness opens wakes the Navigator once, with its options", async () => {
  const w = world(":memory:", { canSteer: false });
  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* opens();
      yield* awaitDelivery();
      yield* advance(2_000);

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

const notices = Effect.flatMap(EventStore, (store) =>
  Effect.gen(function* () {
    const { sequence } = yield* store.model;

    const rows = yield* store.readEvents({
      after: 0,
      upTo: sequence,
      sessionId: LEAD,
      eventTypes: ["SessionNotified"],
    });

    return rows.flatMap(({ event }) =>
      Predicate.isTagged(event, "SessionNotified") ? [event.notification] : []
    );
  })
);

test.each(["dormant", "failed", "limited", "archived"] as const)(
  "a question opened while the Navigator is %s notifies the user, once (ENG-1778)",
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
        // Another question scans the first again.
        yield* opens({ id: RequestId.make("second"), title: "Ship it?", questions: [] });
        yield* relayed(2);

        const sent = yield* notices;
        expect(sent.map(({ title }) => title)).toEqual(["The Lead asks you", "The Lead asks you"]);
        expect(sent[0]!.body).toContain("Which bucket holds the export?");
        expect(sent[1]!.body).toContain("Ship it?");
        expect((yield* owed).every(({ text }) => text?.includes("You were away"))).toBe(true);
      })
    );
  }
);

test.each(["idle", "working", "needs-you"] as const)(
  "a question opened while the Navigator is %s stays with it",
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
        expect(yield* notices).toEqual([]);
      })
    );
  }
);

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
        yield* opens();
        yield* relayed(1);

        yield* settle(how);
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
