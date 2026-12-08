import { expect, test } from "bun:test";
import { DomainEvent, SweepId, Workspace, type SessionId } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { CID, LEAD, WS, draft } from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import { worktreeIdFor } from "../../engine/decider.ts";
import { sessionVulnerabilityTools } from "../../mcp/sessions/vulnerabilities.ts";
import { EventStore } from "../../store/EventStore.ts";
import { v } from "../../vulnerabilities/decider.testing.ts";
import {
  AT,
  finish,
  fix,
  fixtureSession,
  layerAt,
  record,
  start,
} from "../../vulnerabilities/service.testing.ts";
import { Vulnerabilities } from "../../vulnerabilities/service.ts";
import { acceptOf, claimOf } from "../loop/loop.testing.ts";
import { loopedReview } from "./loop.testing.ts";
import { ONE, SR1, SR2, TWO, sweepingEvents } from "./testing.ts";

const one = draft(SR1, "w1", ONE);

const two = draft(SR2, "w2", TWO);

const worker = (id: SessionId, cwd: string, harness: string) =>
  fixtureSession(id, WS, harness, null, { cwd, worktreeId: worktreeIdFor(cwd) });

const run = <A, E>(program: Effect.Effect<A, E, EventStore | Vulnerabilities>) =>
  Effect.runPromise(program.pipe(Effect.provide(layerAt(":memory:"))));

const commit = (events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const seed = (events: ReadonlyArray<DomainEvent>) =>
  commit([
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
    DomainEvent.cases.SessionCreated.make({
      session: fixtureSession(LEAD, WS, "codex", null, { cwd: "/code", worktreeId: null }),
    }),
    DomainEvent.cases.SessionCreated.make({ session: worker(ONE, one.worktree, "codex") }),
    DomainEvent.cases.SessionCreated.make({ session: worker(TWO, two.worktree, "claude") }),
    ...events,
  ]);

const reading = (id: SessionId) =>
  Vulnerabilities.use((service) => sessionVulnerabilityTools(service).book(id));

const reportFix = Effect.gen(function* () {
  yield* start(ONE);
  yield* record(ONE, "Earlier finding");
  yield* fix(ONE, v(1));
  yield* finish(ONE);
});

const advanceRound = (round: number) =>
  Effect.gen(function* () {
    const fixture = loopedReview(round);

    yield* seed(fixture.events.slice(0, fixture.firstDispatch));
    // This unrelated Sweep does not appear in the pair's book, but takes the first number.
    yield* start(LEAD);
    yield* reportFix;
    yield* commit(fixture.events.slice(fixture.firstDispatch));
  });

const openRound = (round: number) =>
  Effect.gen(function* () {
    yield* advanceRound(round);
    yield* start(ONE);
    yield* start(TWO);
  });

test.each([2, 3])(
  "a Round %i Sweep confirms a sibling's earlier record but can't read its in-flight records",
  (round) =>
    run(
      Effect.gen(function* () {
        yield* openRound(round);
        yield* record(ONE, "In-flight record", "src/new.ts");
        const prior = yield* reading(TWO);

        expect([...prior.book.vulnerabilities.keys()].map(String)).toEqual(["V-1"]);
        expect([...prior.book.sweeps.keys()].map(String)).toEqual(["S-2", "S-4"]);
        expect(yield* finish(TWO, [v(2)]).pipe(Effect.flip)).toMatchObject({ code: "E-UNKNOWN" });
        const done = yield* finish(TWO, [v(1)]);

        expect(done.vulnerabilities.get(v(1))?.status).toBe("fixed");
      })
    )
);

test("published history stays visible from Round acceptance through advancement and dispatch", () =>
  run(
    Effect.gen(function* () {
      const { events, firstDispatch } = loopedReview(2);
      const advance = events.findIndex(Predicate.isTagged("LoopRoundStarted"));

      expect(advance).toBeGreaterThan(firstDispatch);
      yield* seed(events.slice(0, firstDispatch));
      yield* reportFix;
      yield* commit(events.slice(firstDispatch, advance));
      const settled = yield* reading(TWO);

      yield* commit(events.slice(advance, advance + 1));
      const advanced = yield* reading(TWO);

      yield* commit(events.slice(advance + 1));
      yield* start(ONE);
      yield* record(ONE, "In-flight record", "src/new.ts");
      const dispatched = yield* reading(TWO);

      expect({
        settled: [...settled.book.vulnerabilities.keys()],
        advanced: [...advanced.book.vulnerabilities.keys()],
        dispatched: [...dispatched.book.vulnerabilities.keys()],
      }).toEqual({ settled: [v(1)], advanced: [v(1)], dispatched: [v(1)] });
    })
  ));

test("earlier fixes remain visible before and after their authors start a new paired Sweep", () =>
  run(
    Effect.gen(function* () {
      yield* advanceRound(2);
      yield* start(TWO);
      yield* fix(ONE, v(1));
      const before = yield* reading(TWO);

      yield* start(ONE);
      const after = yield* reading(TWO);

      for (const view of [before, after])
        expect(view.book.vulnerabilities.get(v(1))?.fixes.map((fix) => fix.afterSweep)).toEqual([
          2,
        ]);
    })
  ));

test("a sibling's confirmation updates a shared record without replacing the other Sweep's observation", () =>
  run(
    Effect.gen(function* () {
      yield* openRound(2);
      yield* finish(TWO, [v(1)]);
      const visible = yield* reading(ONE);
      const observed = yield* finish(ONE, [v(1)]);

      expect({
        status: visible.book.vulnerabilities.get(v(1))?.status,
        heldConfirmation: visible.book.vulnerabilities.get(v(1))?.fixedBy,
        confirmingSweepVisible: visible.book.sweeps.has(SweepId.make("S-4")),
        noLongerFound: observed.sweeps.get(SweepId.make("S-3"))?.noLongerFound.map(String),
        ownConfirmations: observed.sweeps.get(SweepId.make("S-3"))?.fixed,
        storedConfirmation: String(observed.vulnerabilities.get(v(1))?.fixedBy),
      }).toEqual({
        status: "fixed",
        confirmingSweepVisible: false,
        heldConfirmation: null,
        storedConfirmation: "S-4",
        noLongerFound: ["V-1"],
        ownConfirmations: [],
      });
    })
  ));

const decide = (...[command, context]: ReturnType<typeof claimOf> | ReturnType<typeof acceptOf>) =>
  EventStore.use((store) =>
    store.commit({
      commandId: null,
      decide: (model) => {
        const decision = decideConstellation(model.constellations.get(CID), command, context);

        if (decision.rejection !== null) return Effect.fail(decision.rejection);

        return Effect.succeed(decision.events);
      },
    })
  );

const accept = (attempt: typeof one) =>
  Effect.gen(function* () {
    yield* decide(...claimOf(attempt));
    const model = yield* EventStore.use((store) => store.model);

    const revision = model.constellations
      .get(CID)
      ?.graph.attempts.find((a) => a.id === attempt.id)?.revision;

    if (revision === undefined) return yield* Effect.die("Expected a claimed Attempt");

    yield* decide(...acceptOf(attempt, revision));
  });

test("settled standalone pairs can read and confirm each other's records from their own Worktrees", () =>
  run(
    Effect.gen(function* () {
      yield* seed(sweepingEvents());
      yield* reportFix;
      yield* start(TWO);
      yield* record(TWO, "Current other record", "src/new.ts");
      yield* finish(TWO);
      yield* accept(one);
      expect((yield* reading(ONE)).book.vulnerabilities.has(v(2))).toBe(false);
      expect((yield* reading(TWO)).book.vulnerabilities.has(v(1))).toBe(false);
      yield* accept(two);

      const released = yield* reading(TWO);

      expect(released.book.vulnerabilities.get(v(1))?.fixes).toHaveLength(1);
      yield* start(TWO);
      const done = yield* finish(TWO, [v(1)]);

      expect(done.vulnerabilities.get(v(1))?.status).toBe("fixed");
    })
  ));
