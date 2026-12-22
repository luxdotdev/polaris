/**
 * The agent tools against a running Round, through the real store, service and handlers: a
 * sibling pair's in-flight record is planted, and nothing of it reaches a confined pair, a
 * Subagent under one, or the Lead.
 */
import { expect, test } from "bun:test";
import {
  AgentSession,
  DomainEvent,
  SessionId,
  TurnId,
  VulnerabilityCheckout,
  Workspace,
  Worktree,
} from "@polaris/protocol";
import { Effect, Layer, Predicate, Schema } from "effect";
import { TestClock } from "effect/testing";
import { CID, draft, LEAD, WS } from "../../engine/constellation.testing.ts";
import { worktreeIdFor } from "../../engine/decider.ts";
import { unavailableSessions } from "../../mcp/sessions/index.ts";
import { sessionVulnerabilityTools } from "../../mcp/sessions/vulnerabilities.ts";
import { idempotency } from "../../mcp/tools/idempotency.ts";
import { vulnerabilityTools } from "../../mcp/tools/vulnerabilities.ts";
import { EventStore } from "../../store/EventStore.ts";
import { v } from "../../vulnerabilities/decider.testing.ts";
import {
  AT,
  finish,
  fixtureSession,
  layerAt,
  record,
  start,
} from "../../vulnerabilities/service.testing.ts";
import { Vulnerabilities } from "../../vulnerabilities/service.ts";
import { projectTasks } from "../projections.ts";
import { loopedReview } from "./loop.testing.ts";
import { ONE, SR1, SR2, TWO } from "./testing.ts";

const SUB = SessionId.make("pair-one-subagent");

const subagentOf = (id: SessionId, parent: SessionId) =>
  Schema.decodeSync(AgentSession)({
    ...Schema.encodeSync(AgentSession)(
      fixtureSession(id, WS, "claude", null, { cwd: "/tmp/w1", worktreeId: null })
    ),
    subagent: {
      parentSessionId: parent,
      parentTurnId: TurnId.make("t"),
      name: id,
      background: false,
    },
  });

const worker = (id: SessionId, attempt: ReturnType<typeof draft>) => [
  DomainEvent.cases.WorktreeDetected.make({
    worktree: new Worktree({
      id: worktreeIdFor(attempt.worktree),
      workspaceId: WS,
      path: attempt.worktree,
      branch: attempt.branch,
      head: attempt.base,
      createdBySessionId: id,
      isMain: false,
    }),
  }),
  DomainEvent.cases.SessionCreated.make({
    session: fixtureSession(id, WS, "claude", "claude-mythos-5-2", {
      cwd: attempt.worktree,
      worktreeId: null,
    }),
  }),
];

const commit = (events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const { events, firstDispatch } = loopedReview(2);

const advance = events.findIndex(Predicate.isTagged("LoopRoundStarted"));

/** The Workspace, the Lead, both pairs in their Worktrees, ONE's Subagent; Round 1 dispatched. */
const roundOneOf = (logged: ReadonlyArray<DomainEvent>) =>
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
    ...worker(ONE, draft(SR1, "w1", ONE)),
    ...worker(TWO, draft(SR2, "w2", TWO)),
    DomainEvent.cases.SessionCreated.make({ session: subagentOf(SUB, ONE) }),
    ...logged.slice(0, firstDispatch),
  ]);

const roundOne = roundOneOf(events);

/** Round 1: ONE filed V-1 (S-1). Round 2 is dispatched; nobody has started in it yet. */
const roundTwoDispatched = Effect.gen(function* () {
  yield* roundOne;
  yield* start(ONE);
  yield* record(ONE, "Published finding", "src/published.ts");
  yield* finish(ONE);
  yield* commit(events.slice(firstDispatch));
});

/**
 * A logged value as a Daemon before Round stamps wrote it: no Round on a pairing or an Attempt,
 * and every time `at`.
 */
const unstamped = (value: Schema.Json, at: string | null, key?: string): Schema.Json => {
  if (Predicate.isString(value)) return at !== null && /^\d{4}-\d\d-\d\dT/.test(value) ? at : value;

  if (Array.isArray(value)) return value.map((one: Schema.Json) => unstamped(one, at));

  if (value === null || Predicate.isNumber(value) || Predicate.isBoolean(value)) return value;
  const stamped = key === "pairing" || key === "attempt" || key === "attempts";

  return Object.fromEntries(
    Object.entries(value).flatMap(([name, one]) =>
      stamped && name === "round" ? [] : [[name, unstamped(one, at, name)]]
    )
  );
};

const toJson = (encoded: typeof DomainEvent.Encoded) =>
  Schema.decodeSync(Schema.fromJsonString(Schema.Json))(JSON.stringify(encoded));

const relog = (logged: ReadonlyArray<DomainEvent>, at: string | null) =>
  logged.map((event) =>
    Schema.decodeUnknownSync(DomainEvent)(
      unstamped(toJson(Schema.encodeSync(DomainEvent)(event)), at)
    )
  );

const LEGACY_ROUND_ONE_AT = "2026-12-04T10:00:00.000Z";

const LEGACY_WRITE_AT = "2026-12-04T10:01:00.000Z";

const LEGACY_ACCEPT_AT = "2026-12-04T10:02:00.000Z";

const LEGACY_ROUND_TWO_AT = "2026-12-04T10:03:00.000Z";

const legacyRoundOne = relog(events.slice(0, firstDispatch), LEGACY_ROUND_ONE_AT);

/** Replay what ONE's Round 1 Sweep wrote on a Daemon that did not stamp Rounds. */
const legacyRoundOneSweep = Effect.gen(function* () {
  yield* roundOneOf(legacyRoundOne);
  yield* TestClock.setTime(Date.parse(LEGACY_WRITE_AT));
  yield* start(ONE);
  yield* record(ONE, "Published finding", "src/published.ts");
  yield* finish(ONE);

  const store = yield* EventStore;
  const { sequence } = yield* store.model;

  return (yield* store.readVulnerabilityEvents(WS, sequence)).map(({ event }) => event);
}).pipe(Effect.provide(Layer.fresh(layerAt(":memory:"))));

const legacyRoundTwoReady = Effect.gen(function* () {
  yield* TestClock.setTime(Date.parse(LEGACY_ROUND_ONE_AT));
  yield* roundOneOf(legacyRoundOne);
  const logged = yield* legacyRoundOneSweep;

  yield* commit(relog(logged, null));
  yield* TestClock.setTime(Date.parse(LEGACY_ACCEPT_AT));
  yield* commit(relog(events.slice(firstDispatch, advance), LEGACY_ACCEPT_AT));
  yield* TestClock.setTime(Date.parse(LEGACY_ROUND_TWO_AT));
  yield* commit(relog(events.slice(advance, advance + 1), LEGACY_ROUND_TWO_AT));
});

/** Round 2 running: ONE (S-2) and TWO (S-3) started, and TWO filed V-2 in its own Worktree. */
const siblingPlanted = Effect.gen(function* () {
  yield* roundTwoDispatched;
  yield* start(ONE);
  yield* start(TWO);
  yield* record(TWO, "Sibling's unpublished finding", "src/new.ts");
});

const toolsOf = (service: typeof Vulnerabilities.Service) => (sessionId: SessionId) => {
  const tools = vulnerabilityTools(
    { sessionId, ids: idempotency() },
    { ...unavailableSessions, vulnerabilities: sessionVulnerabilityTools(service) }
  );

  return (name: string, input: Readonly<Record<string, Schema.Json>>) =>
    Effect.promise(async () => {
      const result = await tools.find((tool) => tool.name === name)!.call(input);

      return {
        error: result.isError === true,
        text: result.content.map((part) => ("text" in part ? part.text : "")).join("\n"),
      };
    });
};

const stored = Effect.gen(function* () {
  const service = yield* Vulnerabilities;
  const all = yield* service.selected(WS, VulnerabilityCheckout.cases.All.make({}));

  return all.book.vulnerabilities;
});

const run = <A, E>(program: Effect.Effect<A, E, EventStore | Vulnerabilities>) =>
  Effect.runPromise(program.pipe(Effect.provide(layerAt(":memory:"))));

const FIX = { note: "Patched it" };

const PROPOSAL = { reason: "false-positive", note: "Not reachable" };

/** Each probe of the planted record, beside the same probe of an id nothing holds. */
const probes = [
  ["id", { id: "V-2" }, { id: "V-77" }],
  ["sweep", { sweep: "S-3" }, { sweep: "S-77" }],
  ["id in all", { checkout: "all", id: "V-2" }, { checkout: "all", id: "V-77" }],
] as const;

const writes = [
  ["fix", { id: "V-2", fix: FIX }, { id: "V-77", fix: FIX }],
  [
    "proposal",
    { id: "V-2", proposeDismissal: PROPOSAL },
    { id: "V-77", proposeDismissal: PROPOSAL },
  ],
] as const;

test.each([
  ["the sibling pair", ONE, "E-SWEEP-INDEPENDENT"],
  ["a Subagent under the sibling pair", SUB, "E-SWEEP-INDEPENDENT"],
  ["the Lead", LEAD, "E-UNKNOWN"],
] as const)(
  "%s learns nothing of a running Round's record: every probe reads as an id nothing holds",
  (_, session, acrossAll) =>
    run(
      Effect.gen(function* () {
        yield* siblingPlanted;
        const before = yield* stored;
        const as = toolsOf(yield* Vulnerabilities)(session);

        for (const [, planted, missing] of probes) {
          const seen = yield* as("vulnerabilities", planted);
          const nothing = yield* as("vulnerabilities", missing);

          expect(seen.text).toStartWith("checkout" in planted ? acrossAll : "E-UNKNOWN");
          expect(seen.text).toBe(nothing.text.replaceAll("V-77", "V-2").replaceAll("S-77", "S-3"));
        }

        for (const [, planted, missing] of writes) {
          const seen = yield* as("vulnerability_record", planted);
          const nothing = yield* as("vulnerability_record", missing);

          expect(seen.text).toStartWith("E-UNKNOWN");
          expect(seen.text).toBe(nothing.text.replaceAll("V-77", "V-2"));
        }

        for (const checkout of ["all", "workspace", "S-3"]) {
          const listing = yield* as("vulnerabilities", { checkout });

          expect(listing.text).not.toContain("Sibling's unpublished finding");
          expect(listing.text).not.toContain("S-3 ·");
        }

        expect(yield* stored).toEqual(before);
      })
    )
);

test("a pair of a running Round, and a Subagent under it, are refused every checkout read", () =>
  run(
    Effect.gen(function* () {
      yield* siblingPlanted;
      const as = toolsOf(yield* Vulnerabilities);

      for (const session of [ONE, SUB])
        for (const checkout of ["all", "workspace", "S-1", "S-3"]) {
          const answer = yield* as(session)("vulnerabilities", { checkout });

          expect(answer.error).toBe(true);
          expect(answer.text).toContain("E-SWEEP-INDEPENDENT");
        }
    })
  ));

test("the Lead reads a settled Round's record in its pair's Worktree and fixes it there", () =>
  run(
    Effect.gen(function* () {
      yield* siblingPlanted;
      const lead = toolsOf(yield* Vulnerabilities)(LEAD);
      const read = yield* lead("vulnerabilities", { id: "V-1" });
      const all = yield* lead("vulnerabilities", { checkout: "all" });
      const fixed = yield* lead("vulnerability_record", { id: "V-1", fix: FIX });

      expect(read.text).toContain("Published finding");
      expect(read.text).toContain("V-1 is in Worktree");
      expect(all.text).toContain("Published finding");
      expect(fixed).toMatchObject({ error: false });
      expect((yield* stored).get(v(1))?.fixes.at(-1)?.note).toBe(FIX.note);
    })
  ));

test("ENG-1349: a fix worker records a fix on an unstamped settled Round's record while the next Round's pairs are ready", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* legacyRoundTwoReady;
      const model = yield* EventStore.use((store) => store.model);
      const tasks = projectTasks(model.constellations.get(CID)!);

      expect([SR1, SR2].map((id) => tasks.find((task) => task.taskId === id)?.state)).toEqual([
        "ready",
        "ready",
      ]);

      const lead = toolsOf(yield* Vulnerabilities)(LEAD);

      const fixed = yield* lead("vulnerability_record", {
        id: "V-1",
        fix: FIX,
        requestId: "eng-1349-fix",
      });

      expect(fixed.text).not.toContain("E-SWEEP-INDEPENDENT");
      expect(fixed).toMatchObject({ error: false });
      expect((yield* stored).get(v(1))?.fixes.at(-1)?.note).toBe(FIX.note);
    }).pipe(Effect.provide(layerAt(":memory:")), Effect.provide(TestClock.layer()))
  ));

test("a running pair's update and proposal on a settled record stay hidden from the Lead", () =>
  run(
    Effect.gen(function* () {
      yield* siblingPlanted;
      const as = toolsOf(yield* Vulnerabilities);
      const two = as(TWO);

      const writes = [
        yield* two("vulnerability_record", { id: "V-1", suggestedFix: "Sibling's fix idea" }),
        yield* two("vulnerability_record", {
          id: "V-1",
          proposeDismissal: { reason: "mitigated", note: "Sibling's proposal" },
        }),
      ];

      const row = (yield* stored).get(v(1));
      const read = yield* as(LEAD)("vulnerabilities", { id: "V-1" });

      expect(writes.map((one) => (one.error ? one.text : null))).toEqual([null, null]);
      expect([row?.suggestedFix, row?.proposedDismissal?.note]).toEqual([
        "Sibling's fix idea",
        "Sibling's proposal",
      ]);
      expect(read.text).toContain("Published finding");

      for (const hidden of ["Sibling's fix idea", "Sibling's proposal"])
        expect(read.text).not.toContain(hidden);
    })
  ));

const NEW_RECORD = {
  title: "Found again",
  severity: "high",
  locations: [{ path: "src/new.ts" }],
  description: "The same flaw.",
  attackScenario: "The same attack.",
};

/** A confined pair's writes that stay in a record's own book, on the planted id and a missing one. */
const confinedWrites = [
  ["proof", "vulnerability_record", (id: string) => ({ id, proof: [{ test: "t.ts" }] })],
  ["duplicateOf", "vulnerability_record", (id: string) => ({ id, duplicateOf: "V-1" })],
  ["known", "vulnerability_record", (id: string) => ({ ...NEW_RECORD, known: id })],
  [
    "noLongerFinds",
    "sweep_finish",
    (id: string) => ({ clean: [], notChecked: [], noLongerFinds: [id] }),
  ],
] as const;

test.each(confinedWrites)(
  "a confined pair's %s on a sibling's in-flight record answers as for an id nothing holds",
  (write, tool, input) =>
    run(
      Effect.gen(function* () {
        yield* siblingPlanted;
        const before = yield* stored;
        const one = toolsOf(yield* Vulnerabilities)(ONE);
        const planted = yield* one(tool, input("V-2"));
        const missing = yield* one(tool, input("V-77"));

        // A running pair's duplicateOf is refused before any id is read (V-411).
        expect(planted.text).toStartWith(
          write === "duplicateOf" ? "E-SWEEP-INDEPENDENT" : "E-UNKNOWN"
        );
        expect(planted.text).toBe(missing.text.replaceAll("V-77", "V-2"));
        expect(yield* stored).toEqual(before);
      })
    )
);
