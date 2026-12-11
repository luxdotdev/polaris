import { expect, test } from "bun:test";
import {
  Attempt,
  Constellation,
  DomainEvent,
  Loop,
  SessionId,
  type Sweep,
  TurnId,
  Workspace,
  AgentSession,
} from "@polaris/protocol";
import { Effect, Predicate, Schema } from "effect";
import { AT as GRAPH_AT, CID, foldDecision, LEAD, WS } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { agent, Scenario } from "../../vulnerabilities/decider.testing.ts";
import { AT, fixtureSession, layerAt } from "../../vulnerabilities/service.testing.ts";
import { graphData } from "../data.ts";
import { crossBookAccess, CrossBookAccess, visibilitySession } from "./crossBook.ts";
import { loopedReview } from "./loop.testing.ts";
import { graphsOf, ONE, TWO } from "./testing.ts";

const SUB = SessionId.make("pair-one-subagent");

const LEAD_SUB = SessionId.make("lead-subagent");

const SUB_SUB = SessionId.make("pair-one-subagent-subagent");

const ORPHAN = SessionId.make("orphan-subagent");

const GHOST = SessionId.make("not-on-this-host");

const subagentOf = (id: SessionId, parent: SessionId) => {
  const plain = Schema.encodeSync(AgentSession)(fixtureSession(id, WS, "claude", null));

  return Schema.decodeSync(AgentSession)({
    ...plain,
    subagent: {
      parentSessionId: parent,
      parentTurnId: TurnId.make("t"),
      name: id,
      background: false,
    },
  });
};

const modelAt = (events: ReadonlyArray<DomainEvent>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;

      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.WorkspaceRegistered.make({
              workspace: new Workspace({
                id: WS,
                path: "/code",
                name: "Repo",
                isGitRepo: false,
                worktreeRoot: "/tmp",
                hidden: false,
                registeredAt: AT,
              }),
            }),
            ...[LEAD, ONE, TWO].map((id) =>
              DomainEvent.cases.SessionCreated.make({
                session: fixtureSession(id, WS, "codex", null),
              })
            ),
            DomainEvent.cases.SessionCreated.make({ session: subagentOf(SUB, ONE) }),
            DomainEvent.cases.SessionCreated.make({ session: subagentOf(LEAD_SUB, LEAD) }),
            DomainEvent.cases.SessionCreated.make({ session: subagentOf(SUB_SUB, SUB) }),
            DomainEvent.cases.SessionCreated.make({
              session: subagentOf(ORPHAN, SessionId.make("gone")),
            }),
            ...events,
          ]),
      });

      return yield* store.model;
    }).pipe(Effect.provide(layerAt(":memory:")))
  );

const kinds = (model: Awaited<ReturnType<typeof modelAt>>) =>
  Object.fromEntries(
    [ONE, SUB, SUB_SUB, ORPHAN, GHOST, LEAD, LEAD_SUB].map((id) => [
      id,
      crossBookAccess(model, id)._tag,
    ])
  );

test("a pair of a running Round, its Subagents and sessions the Host can't place are confined", async () => {
  const { events, firstDispatch } = loopedReview(2);
  const model = await modelAt(events.slice(0, firstDispatch));

  expect(kinds(model)).toEqual({
    [ONE]: "Confined",
    [SUB]: "Confined",
    [SUB_SUB]: "Confined",
    [ORPHAN]: "Confined",
    [GHOST]: "Confined",
    [LEAD]: "Open",
    [LEAD_SUB]: "Open",
  });
  expect([SUB, SUB_SUB, LEAD_SUB, GHOST, ONE].map((id) => visibilitySession(model, id))).toEqual([
    ONE,
    ONE,
    LEAD,
    GHOST,
    ONE,
  ]);
});

test("once its Round settles a pair reads across books, and is confined again when the next Round dispatches", async () => {
  const { events } = loopedReview(2);
  const advance = events.findIndex(Predicate.isTagged("LoopRoundStarted"));
  const settled = await modelAt(events.slice(0, advance));
  const next = await modelAt(events);

  expect([ONE, SUB, SUB_SUB, GHOST].map((id) => crossBookAccess(settled, id)._tag)).toEqual([
    "Open",
    "Open",
    "Open",
    "Confined",
  ]);
  expect([crossBookAccess(next, ONE)._tag, crossBookAccess(next, SUB)._tag]).toEqual([
    "Confined",
    "Confined",
  ]);
});

/** A Sweep the pair ONE starts in the graph as `events` leave it. */
const pairSweep = (events: ReadonlyArray<DomainEvent>): Sweep => {
  const s = new Scenario();

  s.graphs = graphsOf(foldDecision(undefined, events));
  s.start(agent(ONE, "codex", "daybreak-blue"));

  return [...s.book.sweeps.values()][0]!;
};

test("a Lead's read across books holds the running Round's Sweeps and writes, not earlier Rounds'", async () => {
  const { events, firstDispatch } = loopedReview(2);
  const roundOne = pairSweep(events.slice(0, firstDispatch));
  const roundTwo = pairSweep(events);
  const access = crossBookAccess(await modelAt(events), LEAD);

  if (!CrossBookAccess.$is("Open")(access)) throw new Error("Expected the Lead to read across");

  const at = GRAPH_AT;

  expect({
    roundOne: access.held(roundOne),
    roundTwo: access.held(roundTwo),
    byPairingOne: access.heldContribution({ pairing: roundOne.pairing, sessionId: ONE, at }),
    byPairingTwo: access.heldContribution({ pairing: roundTwo.pairing, sessionId: ONE, at }),
    unpaired: access.heldContribution({ pairing: null, sessionId: LEAD, at }),
    legacyPair: access.heldContribution({ pairing: undefined, sessionId: ONE, at }),
    legacyOther: access.heldContribution({ pairing: undefined, sessionId: LEAD, at }),
  }).toEqual({
    roundOne: false,
    roundTwo: true,
    byPairingOne: false,
    byPairingTwo: true,
    unpaired: false,
    legacyPair: true,
    legacyOther: false,
  });
});

const minute = (m: number) => `2026-10-01T00:${String(m).padStart(2, "0")}:00.000Z`;

/** Round 1's pair Attempts ran 00:00-00:10; Round 2 started at 00:20 and is running. */
const retimed = (model: Awaited<ReturnType<typeof modelAt>>) => {
  const record = model.constellations.get(CID)!;

  const attempts = record.graph.attempts.map((attempt) => {
    const plain = Schema.encodeSync(Attempt)(attempt);

    return Schema.decodeSync(Attempt)(
      attempt.round === 1
        ? { ...plain, startedAt: minute(0), endedAt: minute(10) }
        : { ...plain, startedAt: minute(20) }
    );
  });

  const loops = record.graph.loops.map((loop) => {
    const plain = Schema.encodeSync(Loop)(loop);

    return Schema.decodeSync(Loop)({
      ...plain,
      rounds: plain.rounds.map((r) => ({ ...r, startedAt: minute(r.round === 1 ? 0 : 20) })),
    });
  });

  const graph = new Constellation({ ...graphData(record.graph), attempts, loops });

  return { ...model, constellations: new Map([[CID, { ...record, graph }]]) };
};

test("a legacy write a pair made in a published Round stays readable once the pair has a newer Attempt", async () => {
  const { events } = loopedReview(2);
  const access = crossBookAccess(retimed(await modelAt(events)), LEAD);

  if (!CrossBookAccess.$is("Open")(access)) throw new Error("Expected the Lead to read across");

  const legacy = (at: string) =>
    access.heldContribution({ pairing: undefined, sessionId: ONE, at });

  expect({
    roundOne: legacy(minute(5)),
    between: legacy(minute(15)),
    roundTwo: legacy(minute(25)),
  }).toEqual({ roundOne: false, between: true, roundTwo: true });
});

type Model = Awaited<ReturnType<typeof modelAt>>;

/** `model` with these sessions added or replaced, each a Subagent of the parent given. */
const withSubagents = (model: Model, links: ReadonlyArray<readonly [SessionId, SessionId]>) => {
  const sessions = new Map(model.sessions);
  const entry = model.sessions.get(LEAD)!;

  for (const [id, parent] of links) sessions.set(id, { ...entry, session: subagentOf(id, parent) });

  return { ...model, sessions };
};

test("a running pair anywhere in a Subagent chain confines it, and a chain the Host can't follow fails closed", async () => {
  const running = await modelAt(loopedReview(2).events);
  const loopA = SessionId.make("loop-a");
  const loopB = SessionId.make("loop-b");
  const deep = Array.from({ length: 10 }, (_, i) => SessionId.make(`deep-${i}`));

  const model = withSubagents(running, [
    [ONE, LEAD],
    [loopA, loopB],
    [loopB, loopA],
    ...deep.map((id, i) => [id, deep[i + 1] ?? LEAD] as const),
  ]);

  const cases = [ONE, SUB, ORPHAN, loopA, deep[0]!, LEAD_SUB];

  expect(
    cases.map((id) => [crossBookAccess(model, id)._tag, visibilitySession(model, id)])
  ).toEqual([
    ["Confined", ONE],
    ["Confined", ONE],
    ["Confined", ORPHAN],
    ["Confined", loopA],
    ["Confined", deep[0]!],
    ["Open", LEAD],
  ]);
});
