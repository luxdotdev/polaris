/**
 * Noninterference property test for the Vulnerability agent choke point (ADR 0143, ADR 0146,
 * ENG-1416).
 *
 * For generated sequences of real MCP tool calls by an observer (`non-pair-worker`, `lead`,
 * `lead-and-pair`, `other-review-pair`, `unfollowable-subagent`), every tool result (text and
 * `_meta`) is identical in two worlds that differ only by a running Round's unpublished activity
 * (records, updates, proposals, fixes, merges, confirmations, imports, finished Sweeps).
 *
 * Stated normalisations and exclusions:
 * 1. Fresh-id allocation: Workspace-monotonic `V-<n>` / `S-<n>` counters allocated by the
 *    observer's own `sweep_start`, `import`, or new `vulnerability_record` are bijectively
 *    mapped (`V-FRESH-k` / `S-FRESH-k`). Published ids and hidden running-Round ids are NOT
 *    remapped, so leaking a hidden id or blind-matching a hidden record fails immediately.
 * 2. Sibling pairs of the same running review: excluded where ADR 0129 explicitly defines blind
 *    fingerprint matching (`firstFingerprints`) and shared Fixed status on earlier-Round records.
 * 3. Shared stored-row conflict gate (`E-WRITE-UNAVAILABLE`): on `vulnerability_dismiss` and
 *    every non-pair agent `merge`, and on a re-find, update or `noLongerFinds` naming a record
 *    a hidden (legacy-log) merge moved (V-414, `requireSameId`), when the running Round re-found,
 *    confirmed or merged a target record so the authoritative stored row diverged, World B
 *    refuses with the exact generic `E-WRITE-UNAVAILABLE` (naming nothing hidden) and mutates
 *    nothing; the property asserts that exact generic refusal and stops comparing subsequent
 *    state-dependent steps.
 * 4. Every merge either world answers as applied is in its stored book; a running pair's merge
 *    (`sibling-pair` included) is never applied and answers one fixed refusal (V-407, V-411);
 *    no write answered as applied lands on a record other than the one it named (V-414).
 */
import { afterAll, beforeAll, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gen, property, type Gen } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { VulnerabilityToolView } from "@polaris/protocol";
import { Effect } from "effect";
import { pairMergeRefused } from "./decider.ts";
import { writeUnavailable } from "./refusals.ts";
import {
  type HiddenAction,
  IdNormalizer,
  type ObserverAction,
  type ObserverRole,
  runWorld,
  type ToolAnswer,
  type WorldRun,
  writeSarifFixtures,
} from "./noninterference.testing.ts";
import { pbtRuns, pbtSeed, pbtTimeout } from "../verification/pbt.ts";

let fixtureDir: string | null = null;

const cleanDir = () => {
  if (fixtureDir !== null) {
    rmSync(fixtureDir, { recursive: true, force: true });
    fixtureDir = null;
  }
};

process.on("exit", cleanDir);

beforeAll(() => {
  fixtureDir = mkdtempSync(join(tmpdir(), "polaris-noninterference-prop-"));
  writeSarifFixtures(fixtureDir);
});

afterAll(cleanDir);

const actorGen = gen.constantFrom("one" as const, "two" as const);

const hiddenActionGen: Gen<HiddenAction> = gen.oneOf(
  gen.record({
    kind: gen.constant("record-new" as const),
    actor: actorGen,
    slot: gen.constantFrom(1, 2),
  }),
  gen.record({
    kind: gen.constant("refind" as const),
    actor: actorGen,
    target: gen.constantFrom(1 as const, 2 as const, 3 as const, 4 as const, 5 as const),
  }),
  gen.record({
    kind: gen.constant("proof" as const),
    actor: actorGen,
    target: gen.constantFrom(1 as const, 2 as const, 3 as const),
  }),
  gen.record({
    kind: gen.constant("suggested-fix" as const),
    actor: actorGen,
    target: gen.constantFrom(1 as const, 2 as const),
  }),
  gen.record({
    kind: gen.constant("fix" as const),
    actor: actorGen,
    target: gen.constantFrom(1 as const, 2 as const),
  }),
  gen.record({
    kind: gen.constant("propose" as const),
    actor: actorGen,
    target: gen.constantFrom(1 as const, 2 as const),
  }),
  gen.record({
    kind: gen.constant("confirm-v1" as const),
    actor: actorGen,
  }),
  gen.record({
    kind: gen.constant("merge" as const),
    actor: actorGen,
    from: gen.constantFrom(3 as const, 5 as const),
    into: gen.constant(2 as const),
  }),
  gen.record({
    kind: gen.constant("import-same" as const),
    actor: actorGen,
  }),
  gen.record({
    kind: gen.constant("finish" as const),
    actor: actorGen,
  })
);

const vulnTargetGen = gen.constantFrom(
  1 as const,
  2 as const,
  3 as const,
  4 as const,
  5 as const,
  "fresh" as const,
  "hidden" as const
);

const sweepTargetGen = gen.constantFrom(
  1 as const,
  2 as const,
  "fresh" as const,
  "hidden" as const
);

const observerActionGen: Gen<ObserverAction> = gen.oneOf(
  gen.record({
    kind: gen.constant("list" as const),
    status: gen.constantFrom(
      "open" as const,
      "all" as const,
      "fixed" as const,
      "dismissed" as const
    ),
  }),
  gen.record({ kind: gen.constant("read-id" as const), target: vulnTargetGen }),
  gen.record({ kind: gen.constant("read-sweep" as const), target: sweepTargetGen }),
  gen.record({
    kind: gen.constant("read-checkout" as const),
    checkout: gen.constantFrom(
      "all" as const,
      "workspace" as const,
      "S-1" as const,
      "hidden-sweep" as const
    ),
  }),
  gen.record({ kind: gen.constant("sweep-start" as const) }),
  gen.record({
    kind: gen.constant("import" as const),
    file: gen.constantFrom("same.sarif" as const, "other.sarif" as const),
  }),
  gen.record({
    kind: gen.constant("record-new" as const),
    matchHidden: gen.bool(),
    slot: gen.constantFrom(1, 2),
  }),
  gen.record({ kind: gen.constant("record-known" as const), target: vulnTargetGen }),
  gen.record({
    kind: gen.constant("update" as const),
    target: vulnTargetGen,
    field: gen.constantFrom(
      "proof" as const,
      "suggestedFix" as const,
      "commits" as const,
      "fix" as const,
      "propose" as const
    ),
  }),
  gen.record({
    kind: gen.constant("merge" as const),
    from: gen.constantFrom(2 as const, 3 as const, 5 as const),
    into: gen.constantFrom(1 as const, 2 as const, 3 as const),
  }),
  gen.record({
    kind: gen.constant("sweep-finish" as const),
    noLonger: gen.constantFrom(0 as const, 1 as const, 2 as const, 4 as const, "hidden" as const),
  }),
  gen.record({ kind: gen.constant("lead-dismiss" as const), target: vulnTargetGen })
);

const roleGen = gen.constantFrom<ObserverRole>(
  "non-pair-worker",
  "lead",
  "lead-and-pair",
  "other-review-pair",
  "sibling-pair",
  "sibling-pair-early",
  "unfollowable-subagent"
);

const GENERIC_CONFLICT = writeUnavailable();

const isGenericWriteUnavailable = (answer: ToolAnswer): boolean =>
  answer.isError &&
  answer.text ===
    `${GENERIC_CONFLICT.code}: ${GENERIC_CONFLICT.message}\nFix: ${GENERIC_CONFLICT.fix}` &&
  JSON.stringify(answer.meta) ===
    JSON.stringify(
      VulnerabilityToolView.cases.Refused.make({
        findings: [
          {
            code: GENERIC_CONFLICT.code,
            message: GENERIC_CONFLICT.message,
            fix: GENERIC_CONFLICT.fix,
          },
        ],
      })
    );

/** The record `id` ends at in `world`'s stored book, following merges. */
const resolvedIn = (world: WorldRun, id: string): string => {
  const into = world.stored.get(id)?.mergedInto;

  return into == null ? id : resolvedIn(world, into);
};

const MERGED = /^Merged (V-\d+) into (V-\d+)\./;

/**
 * V-407: a merge answered as applied names the record asked for and the one it joined (a merged
 * away target resolves to its survivor); in the final stored book both resolve to one survivor
 * (later merges move it on) and the joined record holds it.
 */
const expectMergeStored = (world: WorldRun, step: number, from: string) => {
  const named = MERGED.exec(world.answers[step]!.text);
  const into = named?.[2] ?? "no record named";

  expect(named?.[1], `merge at step ${step} answer`).toBe(from);
  expect(resolvedIn(world, from), `merge at step ${step} stored target`).toBe(
    resolvedIn(world, into)
  );
  expect(world.stored.get(into)?.merged, `merge at step ${step} stored`).toContain(from);
};

/** The exact text every running pair's merge answers (V-411): its own error, no record named. */
const PAIR_REFUSAL = Effect.runSync(Effect.flip(pairMergeRefused()));

const PAIR_ROLES = new Set<ObserverRole>([
  "lead-and-pair",
  "other-review-pair",
  "sibling-pair",
  "sibling-pair-early",
  "unfollowable-subagent",
]);

const SIBLING_ROLES = new Set<ObserverRole>(["sibling-pair", "sibling-pair-early"]);

const expectPairMergeRefused = (world: WorldRun, step: number) => {
  const answer = world.answers[step]!;

  expect(answer.isError, `pair merge at step ${step} applied`).toBe(true);
  expect(answer.text, `pair merge at step ${step}`).toBe(
    `${PAIR_REFUSAL.code}: ${PAIR_REFUSAL.message}\nFix: ${PAIR_REFUSAL.fix}`
  );
};

/** The published records a write names; fresh and hidden probes are left to the equality check. */
const PUBLISHED_TARGETS: ReadonlyArray<unknown> = [1, 2, 3, 4, 5];

const namedRecords = (action: ObserverAction): ReadonlyArray<string> => {
  const target =
    action.kind === "record-known" || action.kind === "update"
      ? action.target
      : action.kind === "sweep-finish"
        ? action.noLonger
        : null;

  return PUBLISHED_TARGETS.includes(target) ? [`V-${String(target)}`] : [];
};

/**
 * V-414: a write answered as applied lands on the record it named, so that record is still its
 * own survivor unless the observer itself merged it away with an applied merge.
 */
const expectWritesLandOnNamed = (world: WorldRun, actions: ReadonlyArray<ObserverAction>) => {
  const mergedAwayByObserver = new Set(
    actions.flatMap((action, i) =>
      action.kind === "merge" && world.answers[i]?.isError === false ? [`V-${action.from}`] : []
    )
  );

  actions.forEach((action, i) => {
    if (world.answers[i]?.isError !== false) return;

    for (const id of namedRecords(action))
      if (!mergedAwayByObserver.has(id))
        expect(world.stored.get(id)?.mergedInto ?? null, `write at step ${i} on ${id}`).toBeNull();
  });
};

const STORED_GATED = new Set<ObserverAction["kind"]>([
  "lead-dismiss",
  "merge",
  "record-known",
  "update",
  "sweep-finish",
]);

const RUNS = pbtRuns(12);

propTest(
  "agent tool noninterference across all observer roles against running-Round activity",
  { maxRuns: RUNS, timeout: pbtTimeout(RUNS, 200), ...pbtSeed() },
  property(
    roleGen,
    gen.array(hiddenActionGen, { minLength: 1, maxLength: 5 }),
    gen.array(observerActionGen, { minLength: 1, maxLength: 5 }),
    async (role, generated, actions) => {
      const dir = fixtureDir!;

      // The sibling pair observes as TWO, so only ONE's work is hidden from it.
      const hidden = SIBLING_ROLES.has(role)
        ? generated.map((action) => ({ ...action, actor: "one" as const }))
        : generated;

      const [worldA, worldB] = await Promise.all([
        runWorld(dir, role, [], actions),
        runWorld(dir, role, hidden, actions),
      ]);

      for (const world of [worldA, worldB]) {
        actions.forEach((action, i) => {
          if (action.kind !== "merge") return;

          if (PAIR_ROLES.has(role)) expectPairMergeRefused(world, i);
          else if (world.answers[i]?.isError === false)
            expectMergeStored(world, i, `V-${action.from}`);
        });
        expectWritesLandOnNamed(world, actions);
      }

      // V-411: a confined pair's refusal never depends on hidden work; only a legacy log's merge moves an id.
      if (PAIR_ROLES.has(role) && !hidden.some((action) => action.kind === "merge"))
        actions.forEach((action, i) =>
          expect(
            isGenericWriteUnavailable(worldB.answers[i]!) &&
              !isGenericWriteUnavailable(worldA.answers[i]!),
            `pair refusal at step ${i} (${JSON.stringify(action)}) depends on hidden work`
          ).toBe(false)
        );

      // ADR 0129: a sibling pair blind-matches and shares Fixed status, so only the above holds.
      if (SIBLING_ROLES.has(role)) return;

      const norm = new IdNormalizer(worldA.probeV, worldA.probeS, worldB.probeV, worldB.probeS);

      for (let i = 0; i < actions.length; i += 1) {
        const action = actions[i]!;
        const a = worldA.answers[i]!;
        const b = worldB.answers[i]!;

        // V-366 / V-407 stored-gate integrity: any agent merge, a running pair's included, on
        // running-Round-touched endpoints must refuse generically.
        if (
          action.kind === "merge" &&
          !a.isError &&
          (worldB.hiddenTouched.has(`V-${action.from}`) ||
            worldB.hiddenTouched.has(`V-${action.into}`))
        ) {
          expect(isGenericWriteUnavailable(b), `V-366 stored gate at step ${i}`).toBe(true);
          break;
        }

        // Shared stored-row gate exclusion on the gated writes only: must be exact generic refusal.
        if (STORED_GATED.has(action.kind) && !a.isError && isGenericWriteUnavailable(b)) break;

        norm.register(a.text, b.text, action);
        const normA = norm.normalize("a", a);
        const normB = norm.normalize("b", b);

        expect(normB, `step ${i} (${role}, ${JSON.stringify(action)})`).toBe(normA);
      }
    }
  )
    // Deterministic pinned examples covering every previously found leak class:
    // 1. V-352 & V-361/V-370: Lead dismiss with hidden proof and hidden proposal
    .example([
      "lead",
      [
        { kind: "proof", actor: "one", target: 1 },
        { kind: "propose", actor: "two", target: 1 },
      ],
      [{ kind: "lead-dismiss", target: 1 }],
    ])
    // 2. V-371: Lead that is also a running pair calling lead-dismiss with hidden proposal/proof
    .example([
      "lead-and-pair",
      [
        { kind: "proof", actor: "one", target: 1 },
        { kind: "propose", actor: "two", target: 1 },
      ],
      [{ kind: "lead-dismiss", target: 1 }],
    ])
    // 3. V-353: Non-pair probing hidden record by exact fingerprint
    .example([
      "non-pair-worker",
      [{ kind: "record-new", actor: "one", slot: 1 }],
      [
        { kind: "sweep-start" },
        { kind: "record-new", matchHidden: true, slot: 1 },
        { kind: "list", status: "all" },
      ],
    ])
    // 4. V-362/V-369: Non-pair sweep_finish { noLongerFinds } after hidden confirmation
    .example([
      "non-pair-worker",
      [{ kind: "confirm-v1", actor: "one" }],
      [
        { kind: "sweep-start" },
        { kind: "sweep-finish", noLonger: 1 },
        { kind: "read-id", target: 1 },
      ],
    ])
    // 5. V-367: Non-pair and other-review-pair importing same SARIF report
    .example([
      "lead",
      [{ kind: "import-same", actor: "one" }],
      [
        { kind: "import", file: "same.sarif" },
        { kind: "import", file: "same.sarif" },
      ],
    ])
    // 6. V-366: Non-pair merge after hidden confirmation and re-find
    .example([
      "lead",
      [
        { kind: "confirm-v1", actor: "one" },
        { kind: "refind", actor: "two", target: 3 },
      ],
      [{ kind: "merge", from: 3, into: 1 }],
    ])
    // 8. V-407: another review's pair merges into a record the running Round confirmed Fixed
    .example([
      "other-review-pair",
      [{ kind: "confirm-v1", actor: "one" }],
      [{ kind: "merge", from: 2, into: 1 }],
    ])
    // 9. V-407: a Lead that is also a running pair merges from a record the Round merged away
    .example([
      "lead-and-pair",
      [{ kind: "merge", actor: "one", from: 3, into: 2 }],
      [{ kind: "merge", from: 3, into: 1 }],
    ])
    // 10. V-407 shrunk: a merge into a merged-away record joins its survivor, answer and store alike
    .example([
      "non-pair-worker",
      [{ kind: "record-new", actor: "one", slot: 1 }],
      [
        { kind: "merge", from: 3, into: 1 },
        { kind: "merge", from: 2, into: 3 },
      ],
    ])
    // 11. A later merge moves an earlier merge's survivor on
    .example([
      "non-pair-worker",
      [{ kind: "record-new", actor: "one", slot: 1 }],
      [
        { kind: "merge", from: 3, into: 2 },
        { kind: "merge", from: 2, into: 1 },
      ],
    ])
    // 12. V-407 case 2: a sibling merges into the V-1 its sibling confirmed (fixedBy withheld)
    .example([
      "sibling-pair",
      [{ kind: "confirm-v1", actor: "one" }],
      [
        { kind: "merge", from: 2, into: 1 },
        { kind: "read-id", target: 1 },
      ],
    ])
    // 13. V-414: a legacy hidden merge never redirects the sibling's re-find or noLongerFinds
    .example([
      "sibling-pair",
      [{ kind: "merge", actor: "one", from: 3, into: 2 }],
      [
        { kind: "sweep-start" },
        { kind: "record-known", target: 3 },
        { kind: "update", target: 3, field: "suggestedFix" },
        { kind: "sweep-finish", noLonger: 2 },
      ],
    ])
    // 14. V-414 for a non-pair: its update of a record a hidden merge moved refuses generically
    .example([
      "non-pair-worker",
      [{ kind: "merge", actor: "two", from: 5, into: 2 }],
      [{ kind: "update", target: 5, field: "fix" }],
    ])
    // 15. V-411: an unfollowable Subagent's merge gets the pair's one answer
    .example([
      "unfollowable-subagent",
      [{ kind: "finish", actor: "one" }],
      [{ kind: "merge", from: 2, into: 1 }],
    ])
    // 16. V-420 ordering: TWO's Sweep starts, ONE confirms V-1, TWO re-finds V-1 (no oracle)
    .example([
      "sibling-pair-early",
      [{ kind: "confirm-v1", actor: "one" }],
      [
        { kind: "record-known", target: 1 },
        { kind: "update", target: 1, field: "suggestedFix" },
        { kind: "sweep-finish", noLonger: 1 },
      ],
    ])
    // 7. Hidden merge + import matching published V-2 with suppression
    .example([
      "non-pair-worker",
      [
        { kind: "merge", actor: "one", from: 3, into: 2 },
        { kind: "confirm-v1", actor: "two" },
      ],
      [{ kind: "import", file: "other.sarif" }],
    ])
);
