/**
 * Model-based Tear test of a running pair's merge against its sibling's writes (ADR 0143,
 * ADR 0146; V-407, V-411, V-414). Pairs ONE and TWO of a running Round send merges, re-finds,
 * updates, fixes, finishes and new records in concurrent rounds through the real service, while
 * a merge only an older Daemon could have committed (ONE's, hidden from TWO) lands between them.
 * Every pair merge answers the one fixed refusal, and no write TWO names lands on a survivor.
 */
import {
  CommandId,
  DomainEvent,
  SessionId,
  SweepCoverage,
  VulnerabilityCheckout,
  type VulnerabilityId,
  VulnerabilityRefused,
} from "@polaris/protocol";
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { EffectStepScheduler, labelTask } from "@polaris/protocol/tear-effect";
import { Context, Effect, Exit, Layer, Result, Scope } from "effect";
import { ONE, TWO } from "../constellation/sweeps/testing.ts";
import { WS } from "../engine/constellation.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { pairMergeRefused } from "./decider.ts";
import { draft, v } from "./decider.testing.ts";
import { fingerprintsOf } from "./fingerprint.ts";
import { legacyPairMerge, seeded } from "./runningRound.testing.ts";
import { VulnerabilitiesLive } from "./layer.ts";
import { fix, fixtureSession, finish, record, start } from "./service.testing.ts";
import { Vulnerabilities } from "./service.ts";

const EPOCH_MS = 1_700_000_000_000;

const FIXER = SessionId.make("round1-fixer");

const PUBLISHED = [1, 2, 3, 4] as const;

type Pair = "one" | "two";

type Act =
  | { op: "merge"; by: Pair; from: number; into: number }
  | { op: "legacy"; from: number; into: number }
  | { op: "refind" | "update" | "fix" | "finish"; by: Pair; target: number; stale: boolean }
  | { op: "record"; by: Pair };

type Reply = {
  readonly op: Act["op"];
  readonly ok: boolean;
  readonly refusal: string | null;
};

interface Snap {
  readonly mergedInto: Record<string, string | null>;
}

interface App {
  readonly sched: EffectStepScheduler;
  readonly scope: Scope.Closeable;
  readonly store: EventStore["Service"];
  readonly service: Vulnerabilities["Service"];
  readonly running: Record<Pair, boolean>;
  seq: number;
}

const sessionOf = (by: Pair) => (by === "one" ? ONE : TWO);

const PAIR_REFUSAL = Effect.runSync(Effect.flip(pairMergeRefused()));

const PAIR_REFUSAL_TEXT = `${PAIR_REFUSAL.code}: ${PAIR_REFUSAL.message} / ${PAIR_REFUSAL.fix}`;

const recordOf = (title: string, path: string, known: VulnerabilityId | null) => {
  const recorded = draft(title, "high", path);

  return VulnerabilityCommand.Record({
    draft: recorded,
    fingerprints: fingerprintsOf(recorded, null),
    known,
  });
};

const updateOf = (id: VulnerabilityId, seq: number, fixed: boolean) =>
  VulnerabilityCommand.Update({
    vulnerabilityId: id,
    evidence: null,
    suggestedFix: fixed ? null : `Fix ${seq}.`,
    fix: fixed ? { commit: null, note: `Fixed ${seq}.` } : null,
    proposeDismissal: null,
    links: [],
  });

const commandOf = (action: Exclude<Act, { op: "legacy" }>, seq: number): VulnerabilityCommand => {
  switch (action.op) {
    case "merge":
      return VulnerabilityCommand.Merge({ from: v(action.from), into: v(action.into) });
    case "record":
      return recordOf(`Own flaw ${seq}`, `src/own-${seq}.ts`, null);
    case "refind":
      return recordOf(`Refind ${seq}`, `src/refind-${seq}.ts`, v(action.target));
    case "update":
      return updateOf(v(action.target), seq, false);
    case "fix":
      return updateOf(v(action.target), seq, true);
    case "finish":
      return VulnerabilityCommand.FinishSweep({
        coverage: new SweepCoverage({ clean: ["src"], notChecked: [] }),
        noLongerFinds: [v(action.target)],
      });
  }
};

const send = (app: App, sessionId: SessionId, command: VulnerabilityCommand) =>
  Effect.gen(function* () {
    const { workspaceId, caller } = yield* app.service.agent(sessionId);

    return yield* Effect.result(
      app.service.command({
        workspaceId,
        caller,
        commandId: CommandId.make(`tear-${++app.seq}`),
        command,
      })
    );
  });

const runAction = (app: App, action: Act): Effect.Effect<Reply> => {
  if (action.op === "legacy")
    return labelTask(
      "vuln.legacy-merge",
      legacyPairMerge(ONE, v(action.from), v(action.into)).pipe(
        Effect.as<Reply>({ op: action.op, ok: true, refusal: null }),
        Effect.provideService(EventStore, app.store),
        Effect.orDie
      )
    );

  return labelTask(
    `vuln.${action.op}`,
    Effect.gen(function* () {
      const sessionId = sessionOf(action.by);

      if (action.op !== "merge" && !app.running[action.by]) {
        app.running[action.by] = true;
        yield* send(app, sessionId, VulnerabilityCommand.StartSweep({ scope: `s-${app.seq}` }));
      }

      const res = yield* send(app, sessionId, commandOf(action, app.seq));

      if (action.op === "finish" && Result.isSuccess(res)) app.running[action.by] = false;

      return {
        op: action.op,
        ok: Result.isSuccess(res),
        refusal: Result.isSuccess(res)
          ? null
          : res.failure instanceof VulnerabilityRefused
            ? `${res.failure.code}: ${res.failure.message} / ${res.failure.fix}`
            : "not-found",
      };
    }).pipe(Effect.orDie)
  );
};

const published = Effect.gen(function* () {
  const { setup, rest } = seeded(2, true);

  yield* setup;
  yield* EventStore.use((store) =>
    store.commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(FIXER, WS, "opencode", "oc-1.0", {
              cwd: "/code",
              worktreeId: null,
            }),
          }),
        ]),
    })
  );
  yield* start(ONE);

  for (const id of PUBLISHED) yield* record(ONE, `Published ${id}`, `src/p${id}.ts`);
  yield* finish(ONE);
  yield* rest;
  yield* fix(FIXER, v(1));
  yield* fix(FIXER, v(2));
});

const pairHost = host<App, Act, Reply, Snap>({
  async open() {
    const sched = new EffectStepScheduler({ epochMs: EPOCH_MS });
    const scope = Effect.runSync(Scope.make());

    const built = await sched.runNow(
      Effect.gen(function* () {
        const ctx = yield* Layer.buildWithScope(
          Layer.provideMerge(VulnerabilitiesLive, EventStore.layerSqlite(":memory:")),
          scope
        );

        yield* published.pipe(Effect.provide(ctx));

        return { store: Context.get(ctx, EventStore), service: Context.get(ctx, Vulnerabilities) };
      })
    );

    return { sched, scope, ...built, running: { one: false, two: false }, seq: 0 };
  },
  scheduler: (app) => app.sched,
  act: (app, action) => app.sched.runNow(runAction(app, action)),
  round: (app, actions) =>
    app.sched.runNow(
      Effect.forEach(actions, (a) => runAction(app, a), { concurrency: "unbounded" })
    ),
  async observe(app) {
    const selected = await app.sched.run(
      app.service.selected(WS, VulnerabilityCheckout.cases.All.make({}))
    );

    const mergedInto: Record<string, string | null> = {};

    for (const [id, row] of selected.book.vulnerabilities)
      mergedInto[String(id)] = row.mergedInto === null ? null : String(row.mergedInto);

    return { mergedInto };
  },
  async close(app) {
    await app.sched
      .runNow(Scope.close(app.scope, Exit.void))
      .catch(function ignoreCloseFailure() {});
    app.sched.teardown();
  },
});

const ids = [1, 2, 3, 4, 5, 6] as const;

/** TWO's write naming a record ONE's hidden merge already moved must refuse (V-414). */
const staleFor = (snap: Snap, by: Pair, target: number) =>
  by === "two" && (snap.mergedInto[`V-${target}`] ?? null) !== null;

export default test<Act, Record<string, never>, { pairs: typeof pairHost }>({
  id: "vulnerabilities-pair-merge",
  maxSteps: 12,
  concurrency: 2,
  hosts: { pairs: pairHost },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.pairs;

    const writes = (["refind", "update", "fix", "finish"] as const).flatMap((op) =>
      (["one", "two"] as const).flatMap((by) =>
        PUBLISHED.map((target) =>
          choice<Act>({ op, by, target, stale: staleFor(snap, by, target) })
        )
      )
    );

    return [
      ...(["one", "two"] as const).flatMap((by) => [
        choice<Act>({ op: "record", by }, 3),
        ...ids.flatMap((from) =>
          ids.flatMap((into) =>
            into === from ? [] : [choice<Act>({ op: "merge", by, from, into })]
          )
        ),
      ]),
      ...PUBLISHED.flatMap((from) =>
        PUBLISHED.flatMap((into) =>
          into === from ? [] : [choice<Act>({ op: "legacy", from, into }, 2)]
        )
      ),
      ...writes,
    ];
  },
  act(w, a) {
    w.hosts.pairs.send(a);
  },
  reply(_w, sent, reply) {
    // SAFETY: pairHost's act and round answer only Reply values.
    const r = reply as Reply;
    const action = sent.action;

    if (action.op === "merge") {
      assert(!r.ok, "pair-merge-never-applied", `${JSON.stringify(action)} was applied`);
      expect(r.refusal, "pair-merge-one-answer").toEqual(PAIR_REFUSAL_TEXT);
    }

    if (action.op !== "merge" && action.op !== "legacy" && action.op !== "record")
      assert(
        !(action.stale && r.ok),
        "write-lands-on-named",
        `${JSON.stringify(action)} was applied to a record merged out of TWO's view`
      );
  },
  check(w) {
    const merged = Object.entries(w.snapshots.pairs.mergedInto).filter(([, into]) => into !== null);

    for (const [id, into] of merged)
      assert(
        PUBLISHED.some((p) => `V-${p}` === id) && PUBLISHED.some((p) => `V-${p}` === into),
        "only-legacy-merges-stored",
        `${id} merged into ${String(into)}`
      );
  },
});
