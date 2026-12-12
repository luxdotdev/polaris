import { expect, test } from "bun:test";
import {
  CommandId,
  DomainEvent,
  EvidenceAttachment,
  SweepId,
  VulnerabilityEvidence,
  VulnerabilityLink,
  Workspace,
  Worktree,
  type SessionId,
  type Vulnerability,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { CID, LEAD, WS, draft } from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import { worktreeIdFor } from "../../engine/decider.ts";
import { unavailableSessions } from "../../mcp/sessions/index.ts";
import { sessionVulnerabilityTools } from "../../mcp/sessions/vulnerabilities.ts";
import { idempotency } from "../../mcp/tools/idempotency.ts";
import { vulnerabilityTools } from "../../mcp/tools/vulnerabilities.ts";
import { EventStore } from "../../store/EventStore.ts";
import { VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import { draft as finding, v } from "../../vulnerabilities/decider.testing.ts";
import { fingerprintsOf } from "../../vulnerabilities/fingerprint.ts";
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
  fixtureSession(id, WS, harness, null, { cwd, worktreeId: null });

const run = <A, E>(program: Effect.Effect<A, E, EventStore | Vulnerabilities>) =>
  Effect.runPromise(program.pipe(Effect.provide(layerAt(":memory:"))));

const commit = (events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const seed = (events: ReadonlyArray<DomainEvent>, sharedCheckout?: string, nested = false) =>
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
    DomainEvent.cases.SessionCreated.make({
      session: worker(ONE, sharedCheckout ?? one.worktree, "codex"),
    }),
    ...(nested
      ? [
          DomainEvent.cases.WorktreeDetected.make({
            worktree: new Worktree({
              id: worktreeIdFor(two.worktree),
              workspaceId: WS,
              path: two.worktree,
              branch: two.branch,
              head: two.base,
              createdBySessionId: TWO,
              isMain: false,
            }),
          }),
        ]
      : []),
    DomainEvent.cases.SessionCreated.make({
      session: worker(
        TWO,
        nested ? `${two.worktree}/src` : (sharedCheckout ?? two.worktree),
        "claude"
      ),
    }),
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

      const stored = yield* EventStore.use((store) =>
        Effect.map(store.model, (model) =>
          model.vulnerabilities?.get(WS)?.vulnerabilities.get(v(1))
        )
      );

      expect({
        status: visible.book.vulnerabilities.get(v(1))?.status,
        heldConfirmation: visible.book.vulnerabilities.get(v(1))?.fixedBy,
        observedHeldConfirmation: observed.vulnerabilities.get(v(1))?.fixedBy,
        confirmingSweepVisible: visible.book.sweeps.has(SweepId.make("S-4")),
        noLongerFound: observed.sweeps.get(SweepId.make("S-3"))?.noLongerFound.map(String),
        ownConfirmations: observed.sweeps.get(SweepId.make("S-3"))?.fixed,
        storedConfirmation: String(stored?.fixedBy),
      }).toEqual({
        status: "fixed",
        confirmingSweepVisible: false,
        heldConfirmation: null,
        observedHeldConfirmation: null,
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

test.each([false, true])(
  "a Round 3 pair confirms published history after acceptance in its reused Worktree (subdirectory: %p)",
  (nested) =>
    run(
      Effect.gen(function* () {
        const second = loopedReview(2, undefined, true);
        const third = loopedReview(3, undefined, true);
        yield* seed(second.events.slice(0, second.firstDispatch), undefined, nested);
        yield* start(ONE);
        yield* record(ONE, "Earlier finding");
        yield* finish(ONE);
        yield* commit(second.events.slice(second.firstDispatch));
        yield* fix(ONE, v(1));
        yield* commit(third.events.slice(second.events.length));
        yield* start(TWO);
        yield* start(ONE);
        yield* record(ONE, "In-flight record", "src/new.ts");
        const accepted = third.record.graph.attempts.findLast((attempt) => attempt.taskId === SR2)!;
        yield* accept(accepted);
        const service = yield* Vulnerabilities;

        const tools = vulnerabilityTools(
          { sessionId: TWO, ids: idempotency() },
          { ...unavailableSessions, vulnerabilities: sessionVulnerabilityTools(service) }
        );

        const query = tools.find(({ name }) => name === "vulnerabilities")!;
        const finishTool = tools.find(({ name }) => name === "sweep_finish")!;
        const prior = yield* Effect.promise(() => query.call({ id: v(1) }));
        const hidden = yield* Effect.promise(() => query.call({ id: v(2) }));

        const denied = yield* Effect.promise(() =>
          finishTool.call({ clean: [], notChecked: [], noLongerFinds: [v(2)] })
        );

        const confirmed = yield* Effect.promise(() =>
          finishTool.call({ clean: [], notChecked: [], noLongerFinds: [v(1)] })
        );

        expect(prior.content.map((part) => part.text).join("\n")).toContain("V-1 · High");
        expect(hidden.content.map((part) => part.text).join("\n")).toContain("E-UNKNOWN");
        expect(denied.content.map((part) => part.text).join("\n")).toContain("E-UNKNOWN");
        expect(confirmed.content.map((part) => part.text).join("\n")).toContain("made 1 Fixed");
        expect((yield* reading(TWO)).book.vulnerabilities.get(v(1))?.status).toBe("fixed");
      })
    )
);

const write = (session: SessionId, name: string, command: VulnerabilityCommand) =>
  Vulnerabilities.use((service) =>
    sessionVulnerabilityTools(service).run(session, CommandId.make(name), command)
  );

const update = (
  suggestedFix: string | null,
  evidence: VulnerabilityEvidence | null,
  commits: string[]
) =>
  VulnerabilityCommand.Update({
    vulnerabilityId: v(1),
    suggestedFix,
    evidence,
    links: commits.map((sha) => VulnerabilityLink.cases.Commit.make({ sha })),
    fix: null,
    proposeDismissal: null,
  });

const published = "Use the published configuration";

const changed = "Use the revised configuration";

const suggestedFix = update(changed, null, []);

const locationDraft = finding("Earlier finding", "high", "src/revised.ts");

const findAgain = (draft: ReturnType<typeof finding>) =>
  VulnerabilityCommand.Record({ draft, fingerprints: fingerprintsOf(draft, null), known: v(1) });

const refind = findAgain(locationDraft);

const note = EvidenceAttachment.cases.Test.make({ path: "test/config.test.ts", name: null });

const proved = VulnerabilityEvidence.cases.Proved.make({ attachments: [note] });

const proof = update(null, proved, []);

const refindWithProof = findAgain({ ...locationDraft, evidence: proved });

const sha = "abcdef12";

const commitLink = update(null, null, [sha]);

type Field = boolean | string | Vulnerability["locations"] | Vulnerability["evidence"] | null;

const contributions: Array<{
  name: string;
  command: VulnerabilityCommand;
  read: (record: Vulnerability | undefined) => Field | undefined;
  before: Field;
  after: Field;
}> = [
  {
    name: "suggested fix",
    command: suggestedFix,
    read: (r) => r?.suggestedFix,
    before: published,
    after: changed,
  },
  {
    name: "re-find location",
    command: refind,
    read: (r) => r?.locations,
    before: finding("Earlier finding").locations,
    after: [...finding("Earlier finding").locations, ...locationDraft.locations],
  },
  {
    name: "re-find fingerprint",
    command: refind,
    read: (r) => r?.fingerprints.includes(refind.fingerprints[0] ?? ""),
    before: false,
    after: true,
  },
  {
    name: "updated proof attachment",
    command: proof,
    read: (r) => r?.evidence,
    before: VulnerabilityEvidence.cases.Reasoned.make({}),
    after: proved,
  },
  {
    name: "re-find proof attachment",
    command: refindWithProof,
    read: (r) => r?.evidence,
    before: VulnerabilityEvidence.cases.Reasoned.make({}),
    after: proved,
  },
  {
    name: "Commit link",
    command: commitLink,
    read: (r) => r?.links.some((link) => VulnerabilityLink.guards.Commit(link) && link.sha === sha),
    before: false,
    after: true,
  },
];

test.each(contributions)(
  "a sibling's $name on shared history is held until its Round settles",
  ({ command, read, before, after }) =>
    run(
      Effect.gen(function* () {
        const { events, firstDispatch } = loopedReview(2);

        yield* seed(events.slice(0, firstDispatch));
        yield* reportFix;
        yield* write(ONE, "published", update(published, null, []));
        yield* commit(events.slice(firstDispatch));
        yield* start(ONE);
        yield* start(TWO);
        const own = yield* write(ONE, "current", command);

        expect(read(own.vulnerabilities.get(v(1)))).toEqual(after);
        expect(read((yield* reading(TWO)).book.vulnerabilities.get(v(1)))).toEqual(before);
        yield* finish(ONE);
        yield* finish(TWO);
        const next = loopedReview(3).events.slice(events.length);
        const advance = next.findIndex(Predicate.isTagged("LoopRoundStarted"));

        expect(advance).toBeGreaterThan(0);
        yield* commit(next.slice(0, advance));
        expect(read((yield* reading(TWO)).book.vulnerabilities.get(v(1)))).toEqual(after);
        yield* commit(next.slice(advance));
        expect(read((yield* reading(TWO)).book.vulnerabilities.get(v(1)))).toEqual(after);
      })
    )
);

test("a finished pair's later contributions stay in its open Round", () =>
  run(
    Effect.gen(function* () {
      yield* openRound(2);
      yield* finish(ONE);
      yield* accept(draft(SR1, "w3", ONE));
      const before = (yield* reading(TWO)).book;

      yield* write(ONE, "late-update", update(changed, proved, [sha]));
      yield* start(ONE);
      const own = yield* write(ONE, "late-find", refind);
      yield* finish(ONE);

      expect(own.vulnerabilities.get(v(1))).toMatchObject({
        suggestedFix: changed,
        evidence: proved,
      });
      expect(own.vulnerabilities.get(v(1))?.locations).toContainEqual(locationDraft.locations[0]);
      expect((yield* reading(TWO)).book).toEqual(before);

      yield* finish(TWO);
      yield* accept(draft(SR2, "w4", TWO));
      const released = (yield* reading(TWO)).book;

      expect(released.vulnerabilities.get(v(1))).toEqual(own.vulnerabilities.get(v(1)));
      expect(released.sweeps.size).toBe(before.sweeps.size + 2);
    })
  ));

const sharedMergeRound = (withFix = false) =>
  Effect.gen(function* () {
    const { events, firstDispatch } = loopedReview(2);

    yield* seed(events.slice(0, firstDispatch));
    yield* start(ONE);
    yield* record(ONE, "Earlier primary finding");
    yield* record(ONE, "Earlier second finding", "src/second.ts");

    if (withFix) yield* fix(ONE, v(2));
    yield* finish(ONE);
    yield* commit(events.slice(firstDispatch));
    yield* start(ONE);
    yield* start(TWO);
  });

test.each(["working", "accepted"])(
  "a merge from the %s Attempt leaves its sibling's Round book unchanged",
  (state) =>
    run(
      Effect.gen(function* () {
        yield* sharedMergeRound();

        if (state === "accepted") {
          yield* finish(ONE);
          yield* accept(draft(SR1, "w3", ONE));
        }

        const before = (yield* reading(TWO)).book;

        const own = yield* write(
          ONE,
          "round-merge",
          VulnerabilityCommand.Merge({ from: v(2), into: v(1) })
        );

        expect(own.vulnerabilities.get(v(2))?.mergedInto).toBe(v(1));
        expect(own.sweeps.get(SweepId.make("S-1"))?.found).toEqual([v(1)]);
        expect((yield* reading(TWO)).book).toEqual(before);

        const independent = yield* write(
          TWO,
          "separate-find",
          VulnerabilityCommand.Record({ ...refind, known: v(2) })
        );

        expect(independent.vulnerabilities.get(v(2))?.locations).toContainEqual(
          locationDraft.locations[0]
        );
        expect(independent.sweeps.get(SweepId.make("S-3"))?.found).toEqual([v(2)]);
        yield* finish(TWO);
        yield* start(TWO);
        yield* finish(TWO, [v(2)]);
        const observed = (yield* reading(TWO)).book;

        expect(observed.sweeps.get(SweepId.make("S-4"))?.noLongerFound).toEqual([v(2)]);

        if (state === "working") {
          yield* finish(ONE);
          yield* accept(draft(SR1, "w3", ONE));
        }

        yield* accept(draft(SR2, "w4", TWO));
        const released = (yield* reading(TWO)).book;

        expect(released.vulnerabilities.get(v(2))?.mergedInto).toBe(v(1));
        expect(released.vulnerabilities.get(v(1))?.locations).toContainEqual(
          locationDraft.locations[0]
        );
        expect(released.sweeps.get(SweepId.make("S-1"))?.found).toEqual([v(1)]);
        expect(released.sweeps.get(SweepId.make("S-4"))?.noLongerFound).toEqual([v(1)]);
      })
    )
);

test("a sibling's opposing merge of a record merged out of its view is refused, never dropped (V-407)", () =>
  run(
    Effect.gen(function* () {
      yield* sharedMergeRound();
      yield* write(ONE, "primary-merge", VulnerabilityCommand.Merge({ from: v(2), into: v(1) }));

      const refused = yield* Effect.flip(
        write(TWO, "opposing-merge", VulnerabilityCommand.Merge({ from: v(1), into: v(2) }))
      );

      expect(refused).toMatchObject({ code: "E-WRITE-UNAVAILABLE" });
      expect((yield* reading(TWO)).book.vulnerabilities.get(v(1))?.mergedInto).toBeNull();
      yield* finish(ONE);
      yield* finish(TWO);
      yield* accept(draft(SR1, "w3", ONE));
      yield* accept(draft(SR2, "w4", TWO));
      const settled = (yield* reading(TWO)).book;

      expect(settled.vulnerabilities.get(v(1))?.mergedInto).toBeNull();
      expect(settled.vulnerabilities.get(v(2))?.mergedInto).toBe(v(1));
    })
  ));

const finishBesideMerge = (held: boolean) =>
  run(
    Effect.gen(function* () {
      yield* sharedMergeRound(true);

      if (held)
        yield* write(ONE, "held-merge", VulnerabilityCommand.Merge({ from: v(2), into: v(1) }));
      yield* write(TWO, "found-primary", refind);
      const service = yield* Vulnerabilities;

      const tool = vulnerabilityTools(
        { sessionId: TWO, ids: idempotency() },
        { ...unavailableSessions, vulnerabilities: sessionVulnerabilityTools(service) }
      ).find((one) => one.name === "sweep_finish");

      if (tool === undefined) return yield* Effect.die("Missing sweep_finish");

      const result = yield* Effect.promise(() =>
        tool.call({ clean: ["src"], notChecked: [], noLongerFinds: [v(2)] })
      );

      yield* finish(ONE);
      yield* accept(draft(SR1, "w3", ONE));
      yield* accept(draft(SR2, "w4", TWO));
      const published = (yield* reading(TWO)).book;

      return { result, published };
    })
  );

test("a held merge does not change the sibling's Sweep finish response", async () => {
  const ordinary = await finishBesideMerge(false);
  const held = await finishBesideMerge(true);

  expect(ordinary.result.content.map((part) => part.text).join("\n")).toContain("made 1 Fixed");
  expect(JSON.stringify(held.result)).toBe(JSON.stringify(ordinary.result));
  expect(ordinary.published.vulnerabilities.get(v(2))?.status).toBe("fixed");
  expect(held.published.vulnerabilities.get(v(1))?.status).toBe("open");
  expect(held.published.sweeps.get(SweepId.make("S-3"))?.fixed).toEqual([]);
});

test.each(["before", "after"])(
  "a merge %s the sibling's finish leaves one consistent published observation",
  (when) =>
    run(
      Effect.gen(function* () {
        yield* sharedMergeRound();

        const merge = write(
          ONE,
          "round-merge",
          VulnerabilityCommand.Merge({ from: v(2), into: v(1) })
        );

        if (when === "before") yield* merge;
        yield* write(TWO, "found-primary", refind);
        yield* finish(TWO, [v(2)]);

        // V-407: after TWO's hidden confirmation the merge would reopen it, so it is refused.
        if (when === "after")
          expect(yield* Effect.flip(merge)).toMatchObject({ code: "E-WRITE-UNAVAILABLE" });
        yield* finish(ONE);
        yield* accept(draft(SR1, "w3", ONE));
        yield* accept(draft(SR2, "w4", TWO));
        const book = (yield* reading(TWO)).book;

        expect(book.vulnerabilities.get(v(2))?.mergedInto).toBe(when === "before" ? v(1) : null);

        if (when === "after") return;
        expect(book.sweeps.get(SweepId.make("S-3"))).toMatchObject({
          found: [v(1)],
          noLongerFound: [],
          fixed: [],
        });
      })
    )
);

test.each(["stamped", "legacy"])(
  "a %s update before the sibling starts a Sweep stays held",
  (format) =>
    run(
      Effect.gen(function* () {
        yield* advanceRound(2);
        yield* start(TWO);

        if (format === "stamped") {
          yield* write(ONE, "before-sweep", suggestedFix);
        } else {
          yield* commit([
            DomainEvent.cases.VulnerabilityUpdated.make({
              workspaceId: WS,
              vulnerabilityId: v(1),
              sessionId: ONE,
              suggestedFix: changed,
              evidence: null,
              fix: null,
              links: [],
            }),
          ]);
        }

        expect((yield* reading(ONE)).book.vulnerabilities.get(v(1))?.suggestedFix).toBe(changed);
        expect((yield* reading(TWO)).book.vulnerabilities.get(v(1))?.suggestedFix).toBeNull();
      })
    )
);

const reopenedByOne = Effect.gen(function* () {
  yield* openRound(2);
  yield* finish(TWO, [v(1)]);
  yield* start(TWO);
  yield* finish(ONE);
  yield* start(ONE);
  const mine = yield* write(ONE, "refind-after-fix", refind);

  expect(mine.vulnerabilities.get(v(1))?.status).toBe("open");
  expect((yield* reading(TWO)).book.vulnerabilities.get(v(1))?.status).toBe("fixed");
});

test("a sibling's re-find does not reopen the record in the other pair's view", () =>
  run(
    Effect.gen(function* () {
      yield* reopenedByOne;
      const independent = yield* write(TWO, "independent-refind", refind);

      expect(independent.vulnerabilities.get(v(1))?.status).toBe("open");
    })
  ));

const recordTool = (service: typeof Vulnerabilities.Service) =>
  vulnerabilityTools(
    { sessionId: TWO, ids: idempotency() },
    { ...unavailableSessions, vulnerabilities: sessionVulnerabilityTools(service) }
  ).find((tool) => tool.name === "vulnerability_record");

const openOnlyUpdates = [
  {
    kind: "fix",
    input: { id: "V-1", fix: { note: "Use the revised configuration", commit: "abc1234" } },
  },
  {
    kind: "dismissal proposal",
    input: {
      id: "V-1",
      proposeDismissal: { reason: "false-positive", note: "Checked the configuration" },
    },
  },
];

test.each(openOnlyUpdates)(
  "a $kind on the sibling's visible Fixed record is refused as Fixed",
  ({ input }) =>
    run(
      Effect.gen(function* () {
        yield* reopenedByOne;
        const tool = recordTool(yield* Vulnerabilities);

        if (tool === undefined) return yield* Effect.die("Missing vulnerability_record");
        const result = yield* Effect.promise(() => tool.call(input));
        const message = result.content.map((part) => part.text).join("\n");

        expect(result.isError).toBe(true);
        expect(message).toContain("E-NOT-OPEN: V-1 is Fixed");
        expect(message).not.toContain("stays Open");
        const current = (yield* reading(ONE)).book.vulnerabilities.get(v(1));

        expect(current?.fixes).toHaveLength(1);
        expect(current?.proposedDismissal).toBeNull();
      })
    )
);

const storedRecord = EventStore.use((store) =>
  Effect.map(store.model, (model) => model.vulnerabilities?.get(WS)?.vulnerabilities.get(v(1)))
);

const writeAfterSiblingSweep = (input: (typeof openOnlyUpdates)[number]["input"], held: boolean) =>
  run(
    Effect.gen(function* () {
      yield* seed([], "/code");
      yield* start(TWO);
      yield* record(TWO, "Pre-review finding");
      yield* fix(TWO, v(1));
      yield* finish(TWO);
      yield* commit(sweepingEvents());
      yield* start(ONE);
      yield* finish(ONE, held ? [v(1)] : []);
      const before = yield* storedRecord;
      const tool = recordTool(yield* Vulnerabilities);

      if (tool === undefined) return yield* Effect.die("Missing vulnerability_record");
      expect(before?.status).toBe(held ? "fixed" : "open");
      expect((yield* reading(TWO)).book.vulnerabilities.get(v(1))?.status).toBe("open");
      const result = yield* Effect.promise(() => tool.call(input));
      const own = (yield* reading(TWO)).book.vulnerabilities.get(v(1));
      const after = yield* storedRecord;

      yield* accept(one);
      yield* accept(two);
      const settled = (yield* reading(TWO)).book.vulnerabilities.get(v(1));

      return { result, own, before, after, settled };
    })
  );

test.each(openOnlyUpdates)(
  "a $kind yields the same result with a held confirmation",
  async ({ input }) => {
    const ordinary = await writeAfterSiblingSweep(input, false);
    const held = await writeAfterSiblingSweep(input, true);

    expect(ordinary.result.isError).not.toBe(true);
    expect(held.result).toEqual(ordinary.result);
    expect(held.own?.status).toBe("open");
    expect(held.own?.fixes.map((fix) => fix.commit)).toEqual(
      input.fix === undefined ? ["0a1b2c3d"] : ["0a1b2c3d", input.fix.commit]
    );
    expect(held.own?.proposedDismissal?.note ?? null).toBe(input.proposeDismissal?.note ?? null);
    expect(held.after).toEqual(held.before);
    expect(held.settled?.status).toBe("fixed");
    expect(held.settled?.fixes).toHaveLength(1);
    expect(held.settled?.proposedDismissal).toBeNull();
  }
);

test("a held confirmation blocks the fix but not the other details of a mixed update", async () => {
  const input = {
    id: "V-1",
    fix: { note: "Try another fix", commit: "abcd123" },
    suggestedFix: "Keep this suggestion with the audit history",
  };

  const { result, own, after, settled } = await writeAfterSiblingSweep(input, true);

  expect(result.isError).not.toBe(true);
  expect(own?.fixes.at(-1)?.commit).toBe(input.fix.commit);
  expect(after?.fixedBy).toEqual(SweepId.make("S-2"));
  expect(after?.links).not.toContainEqual(
    VulnerabilityLink.cases.Commit.make({ sha: input.fix.commit })
  );
  expect(settled?.suggestedFix).toBe(input.suggestedFix);
  expect(settled?.fixes).toHaveLength(1);
});

test("a mutation sees a confirmation from the same group commit", () =>
  run(
    Effect.gen(function* () {
      yield* openRound(2);

      const [, refusal] = yield* Effect.all(
        [finish(TWO, [v(1)]), fix(TWO, v(1)).pipe(Effect.flip)],
        { concurrency: "unbounded" }
      );

      expect(refusal).toMatchObject({
        code: "E-NOT-OPEN",
        message: "V-1 is Fixed; recording a fix needs an Open Vulnerability",
      });
    })
  ));

test("a Sweep keeps its observation without confirming a sibling's held fix", () =>
  run(
    Effect.gen(function* () {
      const { events, firstDispatch } = loopedReview(2);

      yield* seed(events.slice(0, firstDispatch));
      yield* start(ONE);
      yield* record(ONE, "Published record");
      yield* finish(ONE);
      yield* commit(events.slice(firstDispatch));
      yield* start(ONE);
      yield* fix(ONE, v(1));
      yield* start(TWO);
      const book = yield* finish(TWO, [v(1)]);

      expect(book.vulnerabilities.get(v(1))?.status).toBe("open");
      const sweep = [...book.sweeps.values()].find((sweep) => sweep.sessionId === TWO);

      expect(sweep?.noLongerFound).toEqual([v(1)]);
      expect(sweep?.fixed).toEqual([]);
    })
  ));

test("a re-find's held fingerprint does not match another pair's draft to a shared record", () =>
  run(
    Effect.gen(function* () {
      yield* reopenedByOne;

      const independent = yield* write(
        TWO,
        "independent-draft",
        VulnerabilityCommand.Record({
          draft: locationDraft,
          fingerprints: fingerprintsOf(locationDraft, null),
          known: null,
        })
      );

      expect(independent.vulnerabilities.get(v(1))?.status).toBe("fixed");
      expect(independent.vulnerabilities.get(v(2))?.locations).toEqual(locationDraft.locations);
    })
  ));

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
