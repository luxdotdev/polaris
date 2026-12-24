/** Only a session outside the fixer's chain of Subagent parents, Fork sources and Starters confirms a fix (ENG-1639). */
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  AgentSession,
  CommandId,
  DomainEvent,
  ScheduleId,
  SessionId,
  Starter,
  SweepId,
  TurnId,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { tempDir } from "../platform/tempDir.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { foldVulnerabilityEvent } from "../store/vulnerabilities.ts";
import { agent, draft, NO_COVERAGE, Scenario, v, WORKSPACE } from "./decider.testing.ts";
import { Vulnerabilities } from "./service.ts";
import {
  finish,
  FINDER,
  fix,
  fixtureSession,
  HOME,
  layerAt,
  record,
  seed,
  start,
} from "./service.testing.ts";

const id = (name: string) => SessionId.make(name);

type Link = Partial<typeof AgentSession.Encoded>;

const startedBy = (name: string): Link => ({
  starter: Starter.cases.AgentSession.make({ sessionId: id(name) }),
});

const subagentOf = (name: string): Link => ({
  subagent: {
    parentSessionId: id(name),
    parentTurnId: TurnId.make("t"),
    name: "helper",
    background: false,
  },
});

/** As the decider commits a Fork: its Starter reads as the user, whoever forked it. */
const forkOf = (name: string): Link => ({ parentSessionId: id(name), forkedFromTurnId: "t" });

const scheduledBy = (...chain: ReadonlyArray<string>): Link => ({
  starter: Starter.cases.Schedule.make({
    scheduleId: ScheduleId.make("nightly"),
    chain: chain.map(id),
  }),
});

/** A Lead the user started, two workers it started, and what those started in turn. */
const LINKS = {
  lead: {},
  worker: startedBy("lead"),
  peer: startedBy("lead"),
  helper: subagentOf("worker"),
  "second-helper": subagentOf("worker"),
  "helper-of-helper": subagentOf("helper"),
  "started-by-helper": startedBy("helper"),
  scheduled: scheduledBy("worker", "lead"),
  fork: forkOf("worker"),
  "second-fork": forkOf("worker"),
  "fork-of-gone": forkOf("gone"),
  orphan: subagentOf("gone"),
  stranger: {},
} satisfies Record<string, Link>;

const sessions = (fixer: string) =>
  Object.entries(LINKS).map(([name, link]) => {
    const session = Schema.decodeSync(AgentSession)({
      // The fixer alone runs on Claude: every other session is on another Harness.
      ...Schema.encodeSync(AgentSession)(
        fixtureSession(id(name), HOME, name === fixer ? "claude" : "codex", null)
      ),
      ...link,
    });

    return DomainEvent.cases.SessionCreated.make({ session, starter: session.starter });
  });

const run = <A, E>(file: string, program: Effect.Effect<A, E, EventStore | Vulnerabilities>) =>
  Effect.runPromise(program.pipe(Effect.provide(layerAt(file))));

const storeFile = () => join(tempDir("polaris-independent-"), "state.sqlite");

const commit = (name: string, events: ReadonlyArray<DomainEvent>) =>
  Effect.flatMap(EventStore, (store) =>
    store.commit({ commandId: CommandId.make(name), decide: () => Effect.succeed(events) })
  );

/** `fixer` records a fix of V-1 that `finder` found. */
const fixedBy = (fixer: string) =>
  Effect.gen(function* () {
    yield* seed;
    yield* commit("sessions", sessions(fixer));
    yield* start(FINDER);
    yield* record(FINDER, "SQL injection in the search route");
    yield* finish(FINDER);
    yield* fix(id(fixer), v(1));
  });

const standing = Effect.gen(function* () {
  const book = yield* (yield* Vulnerabilities).book(HOME);
  const one = book.vulnerabilities.get(v(1))!;
  const sweep = book.sweeps.get(SweepId.make("S-2"))!;

  return { status: one.status, fixedBy: one.fixedBy, sameChain: sweep.sameChain ?? [] };
});

const FIXED = { status: "fixed", fixedBy: "S-2", sameChain: [] };

const OPEN = { status: "open", fixedBy: null, sameChain: ["V-1"] };

const CASES: ReadonlyArray<readonly [fixer: string, sweeper: string, after: unknown]> = [
  ["worker", "helper", OPEN],
  ["helper", "worker", OPEN],
  ["helper", "second-helper", OPEN],
  ["helper-of-helper", "second-helper", OPEN],
  ["worker", "started-by-helper", OPEN],
  ["worker", "scheduled", OPEN],
  ["worker", "lead", OPEN],
  ["lead", "worker", OPEN],
  ["lead", "helper", OPEN],
  // A Fork continues its source on another Harness.
  ["worker", "fork", OPEN],
  ["fork", "worker", OPEN],
  ["fork", "second-fork", OPEN],
  ["fork", "helper", OPEN],
  ["fork", "lead", OPEN],
  ["worker", "fork-of-gone", OPEN],
  ["fork", "peer", FIXED],
  // A chain that can't be followed proves nothing.
  ["worker", "orphan", OPEN],
  ["orphan", "stranger", OPEN],
  // Two workers of one Lead check each other, as a Loop's Sweeps do.
  ["worker", "peer", FIXED],
  ["helper", "peer", FIXED],
  ["lead", "stranger", FIXED],
];

for (const [fixer, sweeper, after] of CASES)
  test(`${sweeper} no longer finds what ${fixer} fixed: ${after === FIXED ? "Fixed" : "stays Open"}`, async () => {
    const file = storeFile();

    await run(
      file,
      Effect.gen(function* () {
        yield* fixedBy(fixer);
        yield* start(id(sweeper));
        yield* finish(id(sweeper), [v(1)]);
        expect<unknown>(yield* standing).toEqual(after);
      })
    );
    expect<unknown>(await run(file, standing)).toEqual(after);
  });

test("a log from before the rule replays with every record's status kept", async () => {
  const file = storeFile();
  const on = { workspaceId: HOME, sweepId: SweepId.make("S-2") };

  const committed = await run(
    file,
    Effect.gen(function* () {
      yield* fixedBy("worker");
      yield* start(id("helper"));
      // What the Daemon committed then for a worker's own Subagent.
      yield* commit("legacy-finish", [
        DomainEvent.cases.SweepFinished.make({
          ...on,
          coverage: NO_COVERAGE,
          noLongerFound: [v(1)],
        }),
        DomainEvent.cases.VulnerabilityFixed.make({ ...on, vulnerabilityId: v(1) }),
      ]);

      return yield* standing;
    })
  );

  expect<unknown>(committed).toEqual(FIXED);
  expect<unknown>(await run(file, standing)).toEqual(FIXED);
});

test("a pair's older view confirmation still replays as Fixed in its own view", () => {
  const s = new Scenario();
  const fixer = agent("worker", "claude", null);
  const sweeper = agent("helper", "codex", null);
  s.start(fixer);
  s.record(fixer, draft("SQL injection in the search route"));
  s.finish(fixer);
  s.fix(fixer, 1);
  s.start(sweeper);

  const seen = foldVulnerabilityEvent(
    s.book,
    DomainEvent.cases.SweepFinished.make({
      workspaceId: WORKSPACE,
      sweepId: SweepId.make("S-2"),
      coverage: NO_COVERAGE,
      noLongerFound: [v(1)],
      viewConfirmations: [v(1)],
    }),
    "2026-12-04T10:01:00.000Z",
    true
  );

  expect(seen.vulnerabilities.get(v(1))?.status).toBe("fixed");
});

test("a later fix by an outside session is confirmed by the same sweeper", () => {
  const s = new Scenario();
  const worker = agent("worker", "claude", null);
  const helper = agent("helper", "codex", null);
  const other = agent("other", "claude", null);
  s.sameChain = (a, b) => a === b || [a, b].every((one) => one !== "other");
  s.start(worker);
  s.record(worker, draft("SQL injection in the search route"));
  s.finish(worker);
  s.fix(worker, 1);
  s.sweep(helper, [1]);
  expect(s.at(1).status).toBe("open");

  // Found again, so the worker's fix no longer stands.
  s.start(other);
  s.record(other, draft("SQL injection in the search route"), 1);
  s.finish(other);
  s.fix(other, 1);
  s.sweep(helper, [1]);
  expect(s.at(1).status).toBe("fixed");
});
