/** V-402 (ENG-1643): one session can't fill a book and stop everyone else's Sweeps. */
import { describe, expect, test } from "bun:test";
import {
  EvidenceAttachment,
  SweepCoverage,
  VulnerabilityEvidence,
  VulnerabilityLink,
  VulnerabilityRefused,
} from "@polaris/protocol";
import { Effect, Result } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { LIST_BUDGET_BYTES, measureList } from "./listSize.ts";
import {
  as,
  FINDER,
  finish,
  FIXER,
  HOME,
  layerAt,
  record,
  seed,
  start,
} from "./service.testing.ts";
import { v } from "./decider.testing.ts";
import { Vulnerabilities } from "./service.ts";
import { SESSION_SHARE_BYTES, sessionShare } from "./sessionShare.ts";

const lines = (tag: string) =>
  Array.from({ length: 16 }, (_, n) => `${tag}${n}`.padEnd(500, "\u0001"));

const FULL = VulnerabilityCommand.FinishSweep({
  coverage: new SweepCoverage({ clean: lines("c"), notChecked: lines("n") }),
  noLongerFinds: [],
});

const BARE = VulnerabilityCommand.FinishSweep({
  coverage: new SweepCoverage({ clean: [], notChecked: [] }),
  noLongerFinds: [],
});

const bookOf = Effect.flatMap(EventStore, (store) =>
  Effect.map(store.model, (model) => model.vulnerabilities!.get(HOME)!)
);

/** FINDER sweeps with the largest coverage until a finish is refused; its Sweep still runs. */
const hogged = Effect.gen(function* () {
  yield* seed;

  while (true) {
    yield* start(FINDER);
    const finished = yield* Effect.result(as(FINDER, FULL));

    if (Result.isFailure(finished)) return finished.failure;
  }
});

const run = <A, E>(program: Effect.Effect<A, E, EventStore | Vulnerabilities>) =>
  Effect.runPromise(program.pipe(Effect.provide(layerAt(":memory:"))));

describe("a session that sweeps until it is refused", () => {
  test(
    "is stopped at its share, with room left for another session's Sweep",
    () =>
      run(
        Effect.gen(function* () {
          const refused = yield* hogged;
          const book = yield* bookOf;

          expect(refused).toBeInstanceOf(VulnerabilityRefused);
          expect(refused).toMatchObject({ code: "E-TOO-LARGE" });
          expect(String(refused)).toContain("this session's Sweeps and records");
          expect(sessionShare(book, FINDER)).toBeLessThanOrEqual(SESSION_SHARE_BYTES);
          expect(measureList(book).bytes).toBeLessThan(LIST_BUDGET_BYTES * 0.6);

          yield* start(FIXER);
          yield* record(FIXER, "Found by another session");
          yield* finish(FIXER);
          expect(sessionShare(yield* bookOf, FIXER)).toBeGreaterThan(0);
        })
      ),
    30_000
  );

  test(
    "still ends its running Sweep bare",
    () =>
      run(
        Effect.gen(function* () {
          yield* hogged;
          yield* as(FINDER, BARE);

          const sweeps = [...(yield* bookOf).sweeps.values()];

          expect(sweeps.filter((sweep) => sweep.endedAt === null)).toEqual([]);
        })
      ),
    30_000
  );
});

describe("a session that keeps adding to another's record (V-523)", () => {
  const text = "\u0001".repeat(8000);

  const nothing = { evidence: null, suggestedFix: null, fix: null, proposeDismissal: null };

  const update = (part: Partial<Parameters<typeof VulnerabilityCommand.Update>[0]>) =>
    VulnerabilityCommand.Update({ vulnerabilityId: v(1), ...nothing, links: [], ...part });

  /** FINDER records V-1, then FIXER adds fixes to it until one is refused. */
  const filled = Effect.gen(function* () {
    yield* seed;
    yield* start(FINDER);
    yield* record(FINDER, "Found first");
    const before = sessionShare(yield* bookOf, FINDER);

    while (true) {
      const added = yield* Effect.result(as(FIXER, update({ fix: { commit: null, note: text } })));

      if (Result.isFailure(added)) return { before, refused: added.failure };
    }
  });

  test(
    "is stopped at its own share, and the finder's stays free",
    () =>
      run(
        Effect.gen(function* () {
          const { before, refused } = yield* filled;
          const book = yield* bookOf;

          expect(refused).toMatchObject({ code: "E-TOO-LARGE" });
          expect(String(refused)).toContain("with what it added to others'");
          expect(sessionShare(book, FIXER)).toBeLessThanOrEqual(SESSION_SHARE_BYTES);
          expect(sessionShare(book, FIXER)).toBeGreaterThan(SESSION_SHARE_BYTES * 0.95);
          expect(sessionShare(book, FINDER)).toBeLessThanOrEqual(before);
          expect(measureList(book).bytes).toBeLessThan(LIST_BUDGET_BYTES * 0.6);

          yield* record(FINDER, "Found after", "src/api/other.ts");
          yield* finish(FINDER);
        })
      ),
    30_000
  );

  test("its proof, commit link, dismissal proposal and suggested fix count to it too", () =>
    run(
      Effect.gen(function* () {
        yield* seed;
        yield* start(FINDER);
        yield* record(FINDER, "Found first");
        const before = sessionShare(yield* bookOf, FINDER);

        const parts = [
          update({
            evidence: VulnerabilityEvidence.cases.Proved.make({
              attachments: [EvidenceAttachment.cases.Repro.make({ command: "run", output: text })],
            }),
          }),
          update({ links: [VulnerabilityLink.cases.Commit.make({ sha: "0a1b2c3d" })] }),
          update({ proposeDismissal: { reason: "mitigated", note: text } }),
          update({ suggestedFix: text }),
        ];

        for (const part of parts) {
          const held = sessionShare(yield* bookOf, FIXER);

          yield* as(FIXER, part);
          expect(sessionShare(yield* bookOf, FIXER)).toBeGreaterThan(held);
        }

        // The finder keeps only the record's own punctuation around them.
        expect(sessionShare(yield* bookOf, FINDER) - before).toBeLessThan(128);
      })
    ));
});
