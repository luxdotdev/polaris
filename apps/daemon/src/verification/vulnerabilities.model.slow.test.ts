/**
 * Random Sweeps, imports, fixes, dismissals, reopens and merges through the real Vulnerabilities
 * decider and fold, against `apply` of `packages/spec/vulnerabilities.qnt` (ENG-1097).
 */
import { expect, test } from "bun:test";
import {
  ConstellationId,
  LeadActor,
  recordNumber,
  SessionId,
  type Severity,
  type Sweep,
  SweepSource,
  type Vulnerability,
} from "@polaris/protocol";
import fc from "fast-check";
import { firstSweepOf } from "../store/vulnerabilities.ts";
import { VulnerabilityCaller, VulnerabilityCommand } from "../vulnerabilities/commands.ts";
import {
  agent,
  draft,
  NO_COVERAGE,
  Scenario,
  USER,
  v,
} from "../vulnerabilities/decider.testing.ts";
import type { ImportedRecord } from "../vulnerabilities/import/report.ts";
import { pbtAssert, pbtRuns, pbtSeed, pbtTimeout } from "./pbt.ts";
import {
  type Fix,
  type Runner,
  severity,
  VulnerabilitiesReference,
} from "./vulnerabilities.reference.testing.ts";

/** The spec's runners, each with its one Agent Session. */
const RUNNERS = {
  opus: {
    runner: { harness: 0, model: 1 },
    caller: agent("opus-session", "claude", "claude-opus-5-5"),
  },
  sonnet: {
    runner: { harness: 0, model: 2 },
    caller: agent("sonnet-session", "claude", "claude-sonnet-5-5"),
  },
  defaulted: { runner: { harness: 0, model: 0 }, caller: agent("default-session", "claude", null) },
  codex: { runner: { harness: 1, model: 0 }, caller: agent("codex-session", "codex", null) },
  // A Subagent of the opus session.
  helper: {
    runner: { harness: 1, model: 3 },
    caller: agent("helper-session", "codex", "gpt-6.1-sol"),
  },
} as const;

type Name = keyof typeof RUNNERS;

const SCANNER: Runner = { harness: -1, model: 0 };

/** One more record than the spec, so a merged record can itself be merged away. */
const RECORDS = [1, 2, 3];

const SEVERITIES: ReadonlyArray<Severity> = ["medium", "high"];

type Step =
  | { readonly kind: "start"; readonly by: Name }
  | {
      readonly kind: "find";
      readonly by: Name;
      readonly record: number;
      readonly given: number;
      /** Named with `known`; else matched by its fingerprint. */
      readonly known: boolean;
    }
  | { readonly kind: "fix"; readonly by: Name; readonly record: number }
  | { readonly kind: "finish"; readonly by: Name; readonly gone: number }
  | {
      readonly kind: "import";
      readonly found: ReadonlyArray<number>;
      readonly given: number;
      readonly gone: number;
    }
  | { readonly kind: "dismiss" | "reopen"; readonly user: boolean; readonly record: number }
  | { readonly kind: "leadDismiss"; readonly of: "opus" | "codex"; readonly record: number }
  | {
      readonly kind: "merge";
      readonly user: boolean;
      readonly dup: number;
      readonly into: number;
    };

const by = fc.constantFrom<Name>("opus", "sonnet", "defaulted", "codex", "helper");

// Mostly the first, so one record's history grows long enough to be fixed and found again.
const record = fc.constantFrom(1, 1, 1, ...RECORDS);

const given = fc.constantFrom(1, 2);

const gone = fc.constantFrom(0, 1, 1, ...RECORDS);

const user = fc.constantFrom(true, true, true, false);

const kind = <K extends Step["kind"]>(name: K) => fc.constant(name);

/** Weighted as the spec's `step`: starting, finding and finishing Sweeps come up most. */
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ kind: kind("start"), by }) },
  {
    weight: 4,
    arbitrary: fc.record({ kind: kind("find"), by, record, given, known: fc.boolean() }),
  },
  { weight: 3, arbitrary: fc.record({ kind: kind("fix"), by, record }) },
  { weight: 4, arbitrary: fc.record({ kind: kind("finish"), by, gone }) },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: kind("import"),
      found: fc.uniqueArray(fc.constantFrom(...RECORDS), { maxLength: 2 }),
      given,
      gone,
    }),
  },
  { weight: 1, arbitrary: fc.record({ kind: kind("dismiss"), user, record }) },
  { weight: 1, arbitrary: fc.record({ kind: kind("reopen"), user, record }) },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: kind("leadDismiss"),
      of: fc.constantFrom("opus" as const, "codex" as const),
      record,
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: kind("merge"),
      user,
      dup: fc.constantFrom(...RECORDS),
      into: fc.constantFrom(...RECORDS),
    }),
  }
);

/** A fix and a whole later Sweep that no longer finds it, which single steps seldom line up. */
const fixAndSweep = fc
  .record({ fixer: by, sweeper: by, record: fc.constantFrom(...RECORDS) })
  .map(({ fixer, sweeper, record }): ReadonlyArray<Step> => [
    { kind: "fix", by: fixer, record },
    { kind: "finish", by: sweeper, gone: 0 },
    { kind: "start", by: sweeper },
    { kind: "finish", by: sweeper, gone: record },
  ]);

const steps = fc
  .array(
    fc.oneof(
      { weight: 12, arbitrary: step.map((one): ReadonlyArray<Step> => [one]) },
      { weight: 1, arbitrary: fixAndSweep }
    ),
    { minLength: 20, maxLength: 100, size: "max" }
  )
  .map((parts) => parts.flat());

const runnerOf = (at: Fix["runner"]) => `${at.harness}/${at.model}`;

const HARNESSES = new Map<string | null, number>([
  [null, -1],
  ["claude", 0],
  ["codex", 1],
]);

const MODELS = new Map<string | null, number>([
  [null, 0],
  ["claude-opus-5-5", 1],
  ["claude-sonnet-5-5", 2],
  ["gpt-6.1-sol", 3],
]);

const realRunner = (of: { readonly harness: string | null; readonly model: string | null }) =>
  runnerOf({ harness: HARNESSES.get(of.harness) ?? NaN, model: MODELS.get(of.model) ?? NaN });

const sorted = (numbers: Iterable<number>) => [...numbers].toSorted((a, b) => a - b);

/** A fix set: the spec's holds one entry for two the same runner recorded after one Sweep. */
const fixSet = (fixes: ReadonlyArray<string>) => [...new Set(fixes)].toSorted();

class World {
  readonly real = new Scenario();
  readonly reference = new VulnerabilitiesReference(RECORDS);
  /** The id the book gave each record, once recorded. */
  private readonly ids = new Map<number, number>();
  private imports = 0;

  constructor() {
    const chain = new Set(["opus-session", "helper-session"]);

    this.real.sameChain = (a, b) => a === b || (chain.has(a) && chain.has(b));
  }

  /** Whether both accepted `step`, or both refused it. */
  play(step: Step) {
    const accepted = this.decide(step) === null;

    expect({ step, accepted }).toEqual({ step, accepted: this.apply(step) });
    expect<unknown>(this.realView()).toEqual(this.referenceView());
  }

  /** An id no record has stands for one not recorded yet. */
  private idOf(record: number) {
    return this.ids.get(record) ?? 90 + record;
  }

  private draftOf(record: number, given: number) {
    return draft(`Flaw ${record}`, SEVERITIES[given - 1], `src/flaw${record}.ts`);
  }

  private imported(record: number, given: number): ImportedRecord {
    return {
      draft: this.draftOf(record, given),
      fingerprints: [`sarif:flaw-${record}`],
      suppression: null,
    };
  }

  /** The next free id is `record`'s when the book did not have it. */
  private numbered(record: number, act: () => string | null) {
    const before = this.real.book.vulnerabilities.size;
    const refused = act();

    if (this.real.book.vulnerabilities.size > before) this.ids.set(record, before + 1);

    return refused;
  }

  private find({ by, record, given, known }: Extract<Step, { kind: "find" }>) {
    return this.numbered(record, () =>
      this.real.send(
        RUNNERS[by].caller,
        VulnerabilityCommand.Record({
          draft: this.draftOf(record, given),
          fingerprints: [`sarif:flaw-${record}`],
          known: known && this.ids.has(record) ? v(this.idOf(record)) : null,
        })
      )
    );
  }

  private importReport({ found, given, gone }: Extract<Step, { kind: "import" }>) {
    this.imports += 1;
    const fresh = found.filter((record) => !this.ids.has(record));
    const before = this.real.book.vulnerabilities.size;

    const refused = this.real.send(
      USER,
      VulnerabilityCommand.Import({
        report: {
          source: new SweepSource({
            format: "sarif",
            tool: "Scanner",
            version: null,
            category: null,
            digest: `report-${this.imports}`,
          }),
          scope: "the API",
          records: found.map((record) => this.imported(record, given)),
          coverage: NO_COVERAGE,
          absent: gone === 0 ? [] : [this.imported(gone, given)],
          complete: false,
          skipped: 0,
        },
      })
    );

    fresh.forEach((record, i) => this.ids.set(record, before + i + 1));

    return refused;
  }

  /** The seat's Sweeps are its worker's, as the commit binds them. */
  private leadOf(of: "opus" | "codex") {
    const { sessionId } = RUNNERS[of].caller;

    return VulnerabilityCaller.Lead({
      seats: [
        {
          lead: new LeadActor({
            constellationId: ConstellationId.make(`${of}-constellation`),
            sessionId: SessionId.make(`${of}-lead`),
            harness: "claude",
            model: null,
          }),
          sweeps: new Set(
            [...this.real.book.sweeps.values()].flatMap((s) =>
              s.sessionId === sessionId ? [s.id] : []
            )
          ),
        },
      ],
    });
  }

  private dismissal(record: number) {
    return VulnerabilityCommand.Dismiss({
      vulnerabilityId: v(this.idOf(record)),
      reason: "false-positive",
      note: "Checked.",
    });
  }

  private decide(step: Step): string | null {
    const caller = (user: boolean) => (user ? USER : RUNNERS.opus.caller);

    switch (step.kind) {
      case "start":
        return this.real.start(RUNNERS[step.by].caller);
      case "find":
        return this.find(step);
      case "fix":
        return this.real.fix(RUNNERS[step.by].caller, this.idOf(step.record));
      case "finish":
        // One not recorded yet has no id to name; the spec reads it as naming none.
        return this.real.finish(
          RUNNERS[step.by].caller,
          this.ids.has(step.gone) ? [this.idOf(step.gone)] : []
        );
      case "import":
        return this.importReport(step);
      case "dismiss":
        return this.real.send(caller(step.user), this.dismissal(step.record));
      case "leadDismiss":
        return this.real.send(this.leadOf(step.of), this.dismissal(step.record));
      case "reopen":
        return this.real.send(
          caller(step.user),
          VulnerabilityCommand.Reopen({ vulnerabilityId: v(this.idOf(step.record)) })
        );
      case "merge":
        return this.real.send(
          caller(step.user),
          VulnerabilityCommand.Merge({
            from: v(this.idOf(step.dup)),
            into: v(this.idOf(step.into)),
          })
        );
    }
  }

  /** A report is a whole Sweep: it says only of Open records that it no longer finds them. */
  private applyImport({ found, given, gone }: Extract<Step, { kind: "import" }>) {
    const { reference } = this;

    reference.start(SCANNER);

    for (const record of found) reference.find(SCANNER, record, given);

    const id = reference.named(gone);

    const absent =
      reference.get(id).status === "open" && !reference.running(SCANNER)?.found.has(id);

    return reference.finish(SCANNER, absent ? gone : 0);
  }

  private apply(step: Step): boolean {
    const { reference } = this;

    switch (step.kind) {
      case "start":
        return reference.start(RUNNERS[step.by].runner);
      case "find":
        return reference.find(RUNNERS[step.by].runner, step.record, step.given);
      case "fix":
        return reference.recordFix(RUNNERS[step.by].runner, step.record);
      case "finish":
        return reference.finish(RUNNERS[step.by].runner, step.gone);
      case "import":
        return this.applyImport(step);
      case "dismiss":
        return reference.dismiss(step.user, step.record);
      case "leadDismiss": {
        const { runner } = RUNNERS[step.of];

        return reference.leadDismiss(
          new Set(reference.sweeps.flatMap((s) => (s.runner === runner ? [s.id] : []))),
          step.record
        );
      }

      case "reopen":
        return reference.reopen(step.user, step.record);
      case "merge":
        return reference.merge(step.user, step.dup, step.into);
    }
  }

  private realRecord(at: Vulnerability) {
    const first = [at.id, ...at.merged].flatMap((id) => {
      const sweep = firstSweepOf(this.real.book.vulnerabilities.get(id)!);

      return sweep === undefined ? [] : [recordNumber(sweep)];
    });

    return {
      id: recordNumber(at.id),
      status: at.status,
      severity: at.severity,
      credits: at.credits.map((c) => [recordNumber(c.sweepId), c.severity]),
      firstSweeps: sorted(new Set(first)),
      fixes: fixSet(at.fixes.map((f) => `${realRunner(f)} after ${f.afterSweep}`)),
      fixedBy: at.fixedBy === null ? 0 : recordNumber(at.fixedBy),
      reopenedByUser: at.reopenedByUser === true,
      leadDismissed: at.dismissal?.lead != null,
    };
  }

  private realView() {
    const { sweeps } = this.real.book;
    const vulnerabilities = [...this.real.book.vulnerabilities.values()];
    const numbers = (ids: ReadonlyArray<Vulnerability["id"]>) => sorted(ids.map(recordNumber));

    const sweepView = (s: Sweep) => ({
      id: recordNumber(s.id),
      runner: realRunner(s),
      ended: s.endedAt !== null,
      found: numbers(s.found),
      noLongerFound: numbers(s.noLongerFound),
    });

    return {
      merged: vulnerabilities.flatMap((at) =>
        at.mergedInto === null ? [] : [[recordNumber(at.id), recordNumber(at.mergedInto)]]
      ),
      records: vulnerabilities.flatMap((at) =>
        at.mergedInto === null ? [this.realRecord(at)] : []
      ),
      sweeps: [...sweeps.values()].map(sweepView),
    };
  }

  private referenceView() {
    const { reference } = this;
    const known = [...this.ids].toSorted(([, a], [, b]) => a - b);

    const numbers = (records: Iterable<number>) =>
      sorted([...records].map((record) => this.idOf(record)));

    return {
      merged: known.flatMap(([record, id]) =>
        reference.get(record).mergedInto === 0 ? [] : [[id, this.idOf(reference.named(record))]]
      ),
      records: known.flatMap(([record, id]) => {
        const r = reference.get(record);

        if (r.mergedInto > 0) return [];

        return [
          {
            id,
            status: r.status,
            severity: SEVERITIES[severity(r) - 1],
            credits: sorted(r.credits.keys()).map((s) => [s, SEVERITIES[r.credits.get(s)! - 1]]),
            firstSweeps: sorted(r.firstSweeps),
            fixes: fixSet(r.fixes.map((f) => `${runnerOf(f.runner)} after ${f.afterSweep}`)),
            fixedBy: r.fixedBy,
            reopenedByUser: r.reopenedByUser,
            leadDismissed: r.leadDismissed,
          },
        ];
      }),
      sweeps: reference.sweeps.map((s) => ({
        id: s.id,
        runner: runnerOf(s.runner),
        ended: s.ended,
        found: numbers(s.found),
        noLongerFound: numbers(s.noLongerFound),
      })),
    };
  }
}

const play = (steps: ReadonlyArray<Step>) => {
  const world = new World();

  for (const step of steps) world.play(step);

  return world.reference.reached;
};

const RUNS = pbtRuns(200);

test(
  "the real decider and fold keep the spec's statuses, Severities, fixes and merges",
  () => {
    pbtAssert(
      import.meta.path,
      fc.property(steps, (steps) => void play(steps)),
      { numRuns: RUNS, ...pbtSeed() }
    );
  },
  pbtTimeout(RUNS, 300)
);

// Its own seed: what the generator reaches does not depend on the run's.
test("the generated histories reach every case the spec's witnesses name", () => {
  const reached = new Set(
    fc.sample(steps, { seed: 1097, numRuns: 500 }).flatMap((steps) => [...play(steps)])
  );

  expect([...reached].toSorted()).toEqual(
    [
      "verified",
      "imported",
      "no-fix",
      "not-later",
      "same-harness-and-model",
      "unknown-model",
      "same-chain",
      "found again",
      "import reopened",
      "late find",
      "dismissed found",
      "reopened",
      "Lead dismissed",
      "Lead refused after a reopen",
      "merged",
      "merged Fixed into one fixed earlier",
      "merged open into dismissed",
      "merged dismissed into open",
      "merged open into fixed",
      "merged fixed into open",
    ].toSorted()
  );
}, 60_000);
