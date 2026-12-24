import { expect, test } from "bun:test";
import {
  AgentSession,
  CommandId,
  DomainEvent,
  SessionId,
  ShareTarget,
  Starter,
  TurnItem,
  WorkspaceId,
} from "@polaris/protocol";
import { Deferred, Effect, Fiber } from "effect";
import { finish, send } from "../../constellation/delivery/testing.ts";
import { ONE, sweepingEvents, TWO } from "../../constellation/sweeps/testing.ts";
import { AT, CID, LEAD, planned } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { privacyRecords } from "../../sharedMemory/crossSession.testing.ts";
import { admitSessionControl } from "../../sharedMemory/crossSession.ts";
import { HistoryOutcome, sessionTools } from "./index.ts";

const SELF = SessionId.make("self-4a1b9c");

const NEIGHBOUR = SessionId.make("neighbour-77d2e0");

const ELSEWHERE = SessionId.make("elsewhere-0c3f51");

const HOME = WorkspaceId.make("ws");

const AWAY = WorkspaceId.make("other-workspace");

const run = <A, E>(effect: Effect.Effect<A, E, EventStore>) =>
  Effect.runPromise(effect.pipe(Effect.provide(EventStore.layerSqlite(":memory:"))));

const create = Effect.fnUntraced(function* (
  sessionId: SessionId,
  title: string,
  workspaceId: WorkspaceId,
  starter: Starter = Starter.cases.User.make({})
) {
  const store = yield* EventStore;

  const created = new AgentSession({
    id: sessionId,
    workspaceId,
    harness: "codex",
    title,
    cwd: "/tmp",
    worktreeId: null,
    state: "idle",
    permissionMode: "supervised",
    model: null,
    effort: null,
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 0,
    contextUsage: null,
    lastError: null,
    createdAt: AT,
    updatedAt: AT,
  });

  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([DomainEvent.cases.SessionCreated.make({ session: created, starter })]),
  });
});

const item = Effect.fnUntraced(function* (sessionId: SessionId, value: TurnItem) {
  const store = yield* EventStore;
  const turn = (yield* store.model).sessions.get(sessionId)!.turns.at(-1)!;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId,
          turnId: turn.id,
          item: value,
          subagentId: null,
        }),
      ]),
  });
});

const turn = Effect.fnUntraced(function* (
  sessionId: SessionId,
  prompt: string,
  ...items: ReadonlyArray<TurnItem>
) {
  yield* send(sessionId, prompt);

  for (const value of items) yield* item(sessionId, value);
  yield* finish(sessionId);
});

const reply = (id: string, text: string) =>
  TurnItem.cases.AssistantMessage.make({ id, text, startedAt: null });

/** Three sessions: SELF and NEIGHBOUR share a Workspace, ELSEWHERE is in another. */
const world = Effect.gen(function* () {
  yield* create(SELF, "Order lunch", HOME);
  yield* create(NEIGHBOUR, "Groceries", HOME);
  yield* create(ELSEWHERE, "Taxes", AWAY);

  yield* turn(
    SELF,
    "Order lunch",
    TurnItem.cases.CommandExecution.make({
      id: "c1",
      startedAt: null,
      command: "open-app delivery",
      cwd: "/tmp",
      output: "Signed in to Uber  Eats as dax; cart has 2 items",
      exitCode: 0,
      status: "completed",
    })
  );
  yield* turn(SELF, "Pick a drink", reply("r2", "Picked sparkling water."));
  yield* turn(
    SELF,
    "Where were we?",
    TurnItem.cases.ToolCall.make({
      id: "t3",
      startedAt: null,
      name: "mcp__polaris__search_history",
      input: { query: "uber eats" },
      output: "Turn 1 · command: Signed in to Uber Eats",
      status: "completed",
    })
  );
  yield* turn(NEIGHBOUR, "Groceries", reply("r4", "Ordered through Uber Eats too."));
  yield* turn(ELSEWHERE, "Taxes", reply("r5", "Uber eats receipts are deductible?"));

  return sessionTools(yield* EventStore);
});

const textOf = (outcome: HistoryOutcome) =>
  HistoryOutcome.$match(outcome, {
    Text: ({ text }) => text,
    NoCaller: () => "NoCaller",
    NotFound: ({ reference }) => `NotFound ${reference}`,
    Ambiguous: ({ reference }) => `Ambiguous ${reference}`,
    Withheld: ({ reference, review }) => `Withheld ${reference} (${review})`,
  });

test("search_history finds every word in an older Turn's command output and names that Turn", async () => {
  const text = await run(
    Effect.gen(function* () {
      const tools = yield* world;

      return textOf(
        yield* tools.searchHistory(SELF, {
          query: "UBER eats",
          scope: "session",
          session: null,
          limit: 20,
        })
      );
    })
  );

  expect(text).toContain("1 matches");
  expect(text).toContain("Turn 1 ·");
  expect(text).toContain("command: $ open-app delivery Signed in to Uber Eats as dax");
  // Its own earlier search_history call echoes the match; that isn't a second hit.
  expect(text).not.toContain("Turn 3");
  expect(text).not.toContain("Groceries");
});

test("a search needs every word, not any of them", async () => {
  const text = await run(
    Effect.gen(function* () {
      const tools = yield* world;

      return textOf(
        yield* tools.searchHistory(SELF, {
          query: "uber pizza",
          scope: "host",
          session: null,
          limit: 20,
        })
      );
    })
  );

  expect(text).toStartWith("No matches");
});

test.each([
  ["workspace", [SELF, NEIGHBOUR], [ELSEWHERE]],
  ["host", [SELF, NEIGHBOUR, ELSEWHERE], []],
] as const)("scope %s searches the sessions it covers", async (scope, found, absent) => {
  const text = await run(
    Effect.gen(function* () {
      const tools = yield* world;

      return textOf(
        yield* tools.searchHistory(SELF, { query: "uber eats", scope, session: null, limit: 20 })
      );
    })
  );

  for (const sessionId of found) expect(text).toContain(sessionId);

  for (const sessionId of absent) expect(text).not.toContain(sessionId);
});

test("read_history opens another session by id prefix or title, and its own by default", async () => {
  const [byPrefix, byTitle, own, missing] = await run(
    Effect.gen(function* () {
      const tools = yield* world;

      const read = (session: string | null) =>
        tools.readHistory(SELF, { session, turns: 2, since: null }).pipe(Effect.map(textOf));

      return [
        yield* read("neighbour-77"),
        yield* read("taxes"),
        yield* read(null),
        yield* read("nobody"),
      ];
    })
  );

  expect(byPrefix).toContain("Assistant: Ordered through Uber Eats too.");
  expect(byTitle).toContain("Assistant: Uber eats receipts are deductible?");
  expect(own).toContain(`Session ${SELF}`);
  expect(own).toContain("Prompt: Where were we?");
  expect(missing).toBe("NotFound nobody");
});

test("an agent-started session opens by a prefix of the id after session_ (ENG-1237, L4)", async () => {
  const [byPrefix, whole, kindOnly] = await run(
    Effect.gen(function* () {
      const tools = yield* world;
      const one = SessionId.make("session_9fbb3f02-5612-4b33-8392-483c4d1c127c");
      const two = SessionId.make("session_1c2d3e4f-5612-4b33-8392-483c4d1c127c");
      yield* create(one, "First agent", HOME);
      yield* create(two, "Second agent", HOME);

      const read = (session: string) =>
        tools.readHistory(SELF, { session, turns: 1, since: null }).pipe(Effect.map(textOf));

      return [yield* read("9fbb3f"), yield* read("session_9fbb3f"), yield* read("sessio")];
    })
  );

  expect(byPrefix).toContain("Session session_9fbb3f02");
  expect(whole).toContain("Session session_9fbb3f02");
  expect(kindOnly).toBe("NotFound sessio");
});

test("sessions lists the Workspace's sessions by default and the Host's on request", async () => {
  const [workspace, host, filtered] = await run(
    Effect.gen(function* () {
      const tools = yield* world;

      const list = (scope: "workspace" | "host", query: string | null) =>
        tools.listSessions(SELF, { scope, query, limit: 20 }).pipe(Effect.map(textOf));

      return [
        yield* list("workspace", null),
        yield* list("host", null),
        yield* list("host", "tax"),
      ];
    })
  );

  expect(workspace).toStartWith("2 sessions:");
  expect(workspace).toContain(`${SELF} · "Order lunch"`);
  expect(workspace).toContain("(this session)");
  expect(workspace).not.toContain(ELSEWHERE);
  expect(host).toStartWith("3 sessions:");
  expect(filtered).toStartWith("1 sessions:");
  expect(filtered).toContain(ELSEWHERE);
});

test("search_history no longer finds a removed Workspace's sessions", async () => {
  const text = await run(
    Effect.gen(function* () {
      const tools = yield* world;
      const store = yield* EventStore;

      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([DomainEvent.cases.WorkspaceRemoved.make({ workspaceId: AWAY })]),
      });

      return textOf(
        yield* tools.searchHistory(SELF, {
          query: "uber eats",
          scope: "host",
          session: null,
          limit: 20,
        })
      );
    })
  );

  expect(text).toContain(NEIGHBOUR);
  expect(text).not.toContain(ELSEWHERE);
  expect(text).not.toContain("deductible");
});

test("read_history opens a Turn by id in whichever session holds it, and pages on from it", async () => {
  const [other, own, onward, missing] = await run(
    Effect.gen(function* () {
      const tools = yield* world;
      const model = yield* (yield* EventStore).model;
      const [first] = model.sessions.get(SELF)!.turns;
      const [theirs] = model.sessions.get(NEIGHBOUR)!.turns;

      const read = (turn: string, turns = 1) =>
        tools
          .readHistory(SELF, { session: null, turns, since: null, turn })
          .pipe(Effect.map(textOf));

      return [
        yield* read(theirs!.id),
        yield* read(first!.id),
        yield* read(first!.id, 2),
        yield* read("no-such-turn"),
      ];
    })
  );

  expect(other).toContain(`Session ${NEIGHBOUR}`);
  expect(other).toContain("is Turn 1 of 1");
  expect(other).toContain("Assistant: Ordered through Uber Eats too.");
  expect(own).toContain("Prompt: Order lunch");
  expect(own).not.toContain("Prompt: Pick a drink");
  expect(onward).toContain("Prompt: Order lunch");
  expect(onward).toContain("Prompt: Pick a drink");
  expect(onward).not.toContain("Prompt: Where were we?");
  expect(missing).toBe("NotFound no-such-turn");
});

/** SR's two pairs sweeping: ONE and TWO each found something, and the Lead read its status. */
const pairedWorld = Effect.gen(function* () {
  yield* create(ONE, "Security review · codex", HOME);
  yield* create(TWO, "Security review · claude", HOME);
  yield* create(LEAD, "Lead", HOME);
  yield* create(NEIGHBOUR, "Groceries", HOME);

  yield* (yield* EventStore).commit({
    commandId: null,
    decide: () => Effect.succeed([...sweepingEvents()]),
  });

  yield* turn(ONE, "Sweep apps/api", reply("r1", "The tenant id comes from the query string."));
  yield* turn(TWO, "Sweep apps/api", reply("r2", "The tenant id check is missing on export."));
  yield* turn(LEAD, "Status", reply("r3", "SR-1 claims the tenant id comes from the query."));
  yield* turn(NEIGHBOUR, "Groceries", reply("r4", "No tenant id here."));

  return sessionTools(yield* EventStore);
});

test("a pair's worker can't read or search its sibling's session, the Lead's or any other", async () => {
  const [sibling, lead, byTitle, searched, own] = await run(
    Effect.gen(function* () {
      const tools = yield* pairedWorld;

      const read = (session: string | null) =>
        tools.readHistory(TWO, { session, turns: 2, since: null }).pipe(Effect.map(textOf));

      return [
        yield* read(ONE),
        yield* read(LEAD),
        yield* read("security review · codex"),
        textOf(
          yield* tools.searchHistory(TWO, {
            query: "tenant",
            scope: "session",
            session: ONE,
            limit: 20,
          })
        ),
        yield* read(null),
      ];
    })
  );

  expect(sibling).toBe(`Withheld ${ONE} (SR)`);
  expect(lead).toBe(`Withheld ${LEAD} (SR)`);
  // Its private title answers as no title at all (V-522).
  expect(byTitle).toBe("NotFound security review · codex");
  expect(searched).toBe(`Withheld ${ONE} (SR)`);
  expect(own).toContain("The tenant id check is missing on export.");
});

test("a name its own session shares with one held from it opens its own, and lists no candidate", async () => {
  const [shared, heldOnly] = await run(
    Effect.gen(function* () {
      const tools = yield* pairedWorld;

      yield* create(ELSEWHERE, "Security review · claude", AWAY);
      yield* create(SELF, "Groceries", AWAY);

      const read = (session: string) =>
        tools.readHistory(TWO, { session, turns: 2, since: null }).pipe(Effect.map(textOf));

      return [yield* read("security review · claude"), yield* read("groceries")];
    })
  );

  expect(shared).toContain(`Session ${TWO}`);
  expect(shared).toContain("The tenant id check is missing on export.");
  // Two sessions held from it carry the name: it learns not even that one does (V-522).
  expect(heldOnly).toBe("NotFound groceries");
});

test("an agent that is no pair finds a held session by its shown title or id, never its own (V-522)", async () => {
  const [bySecret, byUnknown, searched, byShown, byId] = await run(
    Effect.gen(function* () {
      const tools = yield* pairedWorld;

      const read = (session: string) =>
        tools.readHistory(NEIGHBOUR, { session, turns: 2, since: null }).pipe(Effect.map(textOf));

      const search = (session: string) =>
        tools
          .searchHistory(NEIGHBOUR, { query: "tenant", scope: "session", session, limit: 20 })
          .pipe(Effect.map(textOf));

      return [
        yield* read("security review · codex"),
        yield* read("no such title"),
        yield* search("Security review · codex"),
        yield* read("Paired Sweep for SR"),
        yield* read(ONE),
      ];
    })
  );

  expect(bySecret).toBe("NotFound security review · codex");
  expect(byUnknown).toBe("NotFound no such title");
  expect(searched).toBe("NotFound Security review · codex");
  expect(byShown).toBe("Withheld Paired Sweep for SR (SR)");
  expect(byId).toBe(`Withheld ${ONE} (SR)`);
});

test("its Workspace and Host searches, its list and a Turn id reach its own session only", async () => {
  const [workspace, host, listed, turnOfSibling] = await run(
    Effect.gen(function* () {
      const tools = yield* pairedWorld;
      const [theirs] = (yield* (yield* EventStore).model).sessions.get(ONE)!.turns;

      const search = (scope: "workspace" | "host") =>
        tools
          .searchHistory(TWO, { query: "tenant id", scope, session: null, limit: 20 })
          .pipe(Effect.map(textOf));

      return [
        yield* search("workspace"),
        yield* search("host"),
        textOf(yield* tools.listSessions(TWO, { scope: "host", query: null, limit: 20 })),
        textOf(
          yield* tools.readHistory(TWO, { session: null, turns: 1, since: null, turn: theirs!.id })
        ),
      ];
    })
  );

  for (const text of [workspace, host]) {
    expect(text).toContain("1 matches");
    expect(text).toContain("missing on export");
    expect(text).not.toContain("query string");
    expect(text).not.toContain("SR-1 claims");
  }

  expect(listed).toStartWith("1 sessions");
  expect(listed).toContain(TWO);
  expect(listed).not.toContain(ONE);
  expect(turnOfSibling).toStartWith("NotFound");
});

test("the Lead reads no pair's session while they sweep (V-403)", async () => {
  const text = await run(
    Effect.gen(function* () {
      const tools = yield* pairedWorld;

      return textOf(yield* tools.readHistory(LEAD, { session: ONE, turns: 2, since: null }));
    })
  );

  expect(text).toBe(`Withheld ${ONE} (SR)`);
});

const direct = (sessionId: SessionId) => ShareTarget.cases.Session.make({ sessionId });

const readOne = { turns: 1, since: null };

test.each(["live", "expired", "revoked"] as const)(
  "%s Share coverage withholds fenced sessions from MCP history and transcript results",
  (status) =>
    run(
      Effect.gen(function* () {
        const tools = yield* world;
        const store = yield* EventStore;
        const { publish, expose } = privacyRecords(store);
        yield* expose(NEIGHBOUR);
        expect(yield* publish(direct(SELF), status)).toBe(true);
        const turnId = (yield* store.model).sessions.get(NEIGHBOUR)!.turns[0]!.id;

        for (const reference of [NEIGHBOUR, "neighbour-77", "Groceries"]) {
          const outcome = yield* tools.readHistory(SELF, { ...readOne, session: reference });
          expect(HistoryOutcome.$is("NotFound")(outcome)).toBe(true);
        }

        const byTurn = yield* tools.readHistory(SELF, { ...readOne, session: null, turn: turnId });
        expect(HistoryOutcome.$is("NotFound")(byTurn)).toBe(true);
        expect(textOf(yield* tools.transcript(SELF, NEIGHBOUR, readOne))).toBe(
          `NotFound ${NEIGHBOUR}`
        );

        const listed = textOf(
          yield* tools.listSessions(SELF, { scope: "host", query: null, limit: 20 })
        );

        expect(listed).toContain(ELSEWHERE);
        expect(listed).not.toContain(NEIGHBOUR);

        const found = textOf(
          yield* tools.searchHistory(SELF, {
            scope: "host",
            session: null,
            query: "Uber Eats",
            limit: 20,
          })
        );

        expect(found).toContain("Uber eats receipts are deductible?");
        expect(found).not.toContain("Ordered through Uber Eats too.");
      })
    )
);

test("metadata and empty pages do not inherit a fence, but a delivered transcript does", () =>
  run(
    Effect.gen(function* () {
      const tools = yield* world;
      const store = yield* EventStore;
      const { publish, expose } = privacyRecords(store);
      yield* expose(NEIGHBOUR);

      const listed = textOf(
        yield* tools.listSessions(SELF, { scope: "host", query: null, limit: 20 })
      );

      expect(listed).toContain(NEIGHBOUR);

      const empty = textOf(
        yield* tools.readHistory(SELF, { ...readOne, session: NEIGHBOUR, since: 20 })
      );

      expect(empty).toContain("No Turns yet.");
      expect(store.memoryPrivacy.exposed(SELF)).toBe(false);

      const delivered = textOf(yield* tools.transcript(SELF, NEIGHBOUR, readOne));

      expect(delivered).toContain("Ordered through Uber Eats too.");
      expect(yield* publish(direct(SELF))).toBe(false);
      expect(yield* publish(direct(ELSEWHERE))).toBe(true);
    })
  ));

test.each(["share", "exposure"] as const)(
  "%s committed during transcript assembly is rechecked before delivery",
  (boundary) =>
    run(
      Effect.gen(function* () {
        yield* world;
        const store = yield* EventStore;
        const { publish, expose } = privacyRecords(store);

        if (boundary === "share") yield* expose(NEIGHBOUR);
        else expect(yield* publish(direct(SELF))).toBe(true);

        const tools = sessionTools({
          ...store,
          readTurnItems: (options) =>
            store
              .readTurnItems(options)
              .pipe(
                Effect.tap(() =>
                  boundary === "share"
                    ? publish(direct(SELF))
                    : expose(NEIGHBOUR).pipe(Effect.orDie)
                )
              ),
        });

        expect(textOf(yield* tools.transcript(SELF, NEIGHBOUR, readOne))).toBe(
          `NotFound ${NEIGHBOUR}`
        );
        expect(store.memoryPrivacy.exposed(SELF)).toBe(false);
      })
    )
);

test("a former Lead retains historical Share coverage after leaving the graph", () =>
  run(
    Effect.gen(function* () {
      const tools = yield* world;
      const store = yield* EventStore;
      yield* create(LEAD, "Lead", HOME);
      const { publish, expose } = privacyRecords(store);
      yield* expose(NEIGHBOUR);

      const events = [
        DomainEvent.cases.ConstellationStarted.make({
          constellationId: CID,
          revision: 0,
          constellation: planned().graph,
        }),
        DomainEvent.cases.LeadChanged.make({
          constellationId: CID,
          revision: 1,
          from: LEAD,
          to: ELSEWHERE,
          summary: "Handover",
        }),
      ];

      yield* store.commit({ commandId: null, decide: () => Effect.succeed(events) });
      expect(
        yield* publish(ShareTarget.cases.Constellation.make({ constellationId: CID }), "revoked")
      ).toBe(true);
      expect(textOf(yield* tools.transcript(LEAD, NEIGHBOUR, readOne))).toBe(
        `NotFound ${NEIGHBOUR}`
      );
    })
  ));

test("queued control admission observes preceding committed Share membership", () =>
  run(
    Effect.gen(function* () {
      yield* world;
      const store = yield* EventStore;
      yield* create(LEAD, "Lead", HOME);
      const { publish, expose } = privacyRecords(store);
      yield* expose(NEIGHBOUR);
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.ConstellationStarted.make({
              constellationId: CID,
              revision: 0,
              constellation: planned().graph,
            }),
          ]),
      });
      expect(yield* publish(ShareTarget.cases.Constellation.make({ constellationId: CID }))).toBe(
        true
      );
      const commandId = CommandId.make("queued-control");

      const membership = store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.LeadChanged.make({
              constellationId: CID,
              revision: 1,
              from: LEAD,
              to: ELSEWHERE,
              summary: "Handover",
            }),
          ]),
      });

      const control = store.commit({
        commandId,
        authorize: admitSessionControl(store, ELSEWHERE, NEIGHBOUR),
        decide: () => Effect.succeed([]),
      });

      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();

      const blocker = yield* Effect.forkChild(
        store.commit({
          commandId: null,
          decide: () =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as([])
            ),
        })
      );

      const [changed, checked] = yield* Effect.gen(function* () {
        yield* Deferred.await(entered);
        // An immediate child enqueues synchronously and then suspends on its commit result.
        const changed = yield* Effect.forkChild(membership, { startImmediately: true });
        const checked = yield* Effect.forkChild(Effect.flip(control), { startImmediately: true });

        return [changed, checked] as const;
      }).pipe(Effect.ensuring(Deferred.succeed(release, undefined)));

      yield* Fiber.join(blocker);
      yield* Fiber.join(changed);
      const refused = yield* Fiber.join(checked);

      expect(refused).toMatchObject({ id: NEIGHBOUR });
      expect(yield* store.hasCommandReceipt(commandId)).toBe(false);
    })
  ));

test("a caller with a historically shared Starter cannot read or control a fenced session", () =>
  run(
    Effect.gen(function* () {
      const tools = yield* world;
      const store = yield* EventStore;
      const { publish, expose } = privacyRecords(store);
      yield* expose(NEIGHBOUR);
      expect(yield* publish(direct(SELF), "revoked")).toBe(true);
      const child = SessionId.make("child-of-shared-starter");
      yield* create(child, "Child", HOME, Starter.cases.AgentSession.make({ sessionId: SELF }));

      expect(textOf(yield* tools.transcript(child, NEIGHBOUR, readOne))).toBe(
        `NotFound ${NEIGHBOUR}`
      );
      expect(textOf(yield* tools.transcript(child, ELSEWHERE, readOne))).toContain(
        "Uber eats receipts"
      );
      expect(yield* Effect.flip(admitSessionControl(store, child, NEIGHBOUR))).toMatchObject({
        id: NEIGHBOUR,
      });
    })
  ));
