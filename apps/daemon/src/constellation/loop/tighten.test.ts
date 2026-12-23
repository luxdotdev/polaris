/** Tightening a started Loop's count (ENG-1255): what is taken, refused, and read afterwards. */
import { expect, test } from "bun:test";
import {
  CommandId,
  type ConstellationCommand,
  CountSource,
  DomainEvent,
  ExitCondition,
  LoopAction,
  LoopReading,
  PlanOperation,
  type Severity,
} from "@polaris/protocol";
import { Effect, Layer, Predicate, Stream } from "effect";
import { decideConstellation } from "../../engine/constellation.ts";
import {
  apply,
  C,
  CID,
  ctx,
  foldDecision,
  HOST,
  LEAD,
  WS,
} from "../../engine/constellation.testing.ts";
import { decideConstellationJournal } from "../journal.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { fixtureSession } from "../../vulnerabilities/service.testing.ts";
import { ConstellationOwner } from "../runtime.ts";
import { countOpen, LoopChecks } from "./check.ts";
import { loopStatusLines, readingText } from "./format.ts";
import { firstRound, L } from "./loop.testing.ts";
import { loopOf, roundBasis } from "./model.ts";
import { LoopRunner, loopRunnerLayer } from "./runner.ts";

const count = (severity: Severity, atMost = 0) =>
  ExitCondition.cases.Count.make({
    of: CountSource.cases.OpenVulnerabilities.make({ severity }),
    atMost,
  });

const lint = ExitCondition.cases.Command.make({ command: "bun run lint" });

const checks = ExitCondition.cases.Checks.make({});

const tighten = (until: ExitCondition) =>
  C.Loop.make({
    constellationId: CID,
    taskId: L,
    action: LoopAction.cases.Tighten.make({ until }),
  });

const codes = (record: ConstellationRecord, command: ConstellationCommand) =>
  decideConstellation(record, command, ctx()).rejection?.findings.map((f) => f.code) ?? [];

const OPEN: ReadonlyArray<{ severity: Severity; status: string }> = [
  { severity: "medium", status: "open" },
];

const countReading = (severity: Severity) => {
  const { count: open, breakdown } = countOpen(
    OPEN,
    CountSource.cases.OpenVulnerabilities.make({ severity })
  );

  return LoopReading.cases.Count.make({ count: open, breakdown: [...breakdown], summary: null });
};

const read = (record: ConstellationRecord, reading: LoopReading) => {
  const loop = loopOf(record.graph, L)!;

  const decision = decideConstellationJournal(
    record,
    {
      type: "loopChecked",
      taskId: L,
      round: loop.round,
      reading,
      basis: { attempts: roundBasis(record.graph, loop), head: null },
      runId: null,
    },
    ctx()
  );

  expect(decision.rejection).toBeNull();

  return foldDecision(record, decision.events);
};

test.each([
  ["a lower Severity", count("high", 2), count("medium", 2), true],
  ["a lower bound", count("high", 2), count("high", 1), true],
  ["both", count("high", 2), count("low", 0), true],
  ["the same bar", count("high", 2), count("high", 2), false],
  ["a higher Severity", count("medium"), count("high"), false],
  ["a higher bound", count("high", 0), count("high", 1), false],
  ["a lower Severity with a higher bound", count("high", 0), count("low", 5), false],
  ["a higher Severity with a lower bound", count("medium", 2), count("high", 0), false],
  ["another kind of condition", count("high"), lint, false],
  ["another command", lint, ExitCondition.cases.Command.make({ command: "true" }), false],
  ["a count for a command", lint, count("low"), false],
  ["a count for the checks", checks, count("low"), false],
] as const)("%s: tightened only when it is stricter", (_what, from, to, taken) => {
  const { record } = firstRound(from);

  if (!taken) {
    expect(codes(record, tighten(to))).toEqual(["E-LOOP-LOOSER"]);

    return;
  }

  const after = apply(record, tighten(to)).graph;

  expect(loopOf(after, L)).toMatchObject({ status: "running", round: 1, until: to });
  expect(after.tasks.find((t) => t.id === L)?.loop).toEqual({ until: to, cap: 3 });
});

test("refusing to tighten a command Loop doesn't repeat its command, which may be private", () => {
  const rejection = decideConstellation(
    firstRound(lint).record,
    tighten(count("low")),
    ctx()
  ).rejection;

  expect(rejection?.findings.map((f) => f.code)).toEqual(["E-LOOP-LOOSER"]);
  expect(JSON.stringify(rejection?.findings)).not.toContain(lint.command);
});

test("a Round with no High but an open Medium runs again once the bar is Medium", () => {
  const { record } = firstRound(count("high"));

  expect(loopOf(read(record, countReading("high")).graph, L)?.status).toBe("exited");

  const raised = read(apply(record, tighten(count("medium"))), countReading("medium"));

  expect(loopOf(raised.graph, L)).toMatchObject({ status: "running", round: 2 });
  expect(loopStatusLines(loopOf(raised.graph, L)!)[0]).toBe(
    "  Loop · round 2 of 3 · until no open vulnerability ≥ Medium"
  );
});

test("a stopped Loop is tightened and stays stopped; an exited or ended one is refused", () => {
  const { record } = firstRound(count("high"));
  const unread = LoopReading.cases.Count.make({ count: null, breakdown: [], summary: "no store" });
  const stopped = apply(read(record, unread), tighten(count("medium")));

  expect(loopOf(stopped.graph, L)).toMatchObject({ status: "unchecked", until: count("medium") });

  const exited = read(record, countReading("high"));

  expect(codes(exited, tighten(count("medium")))).toEqual(["E-LOOP-STATE"]);

  const ended = apply(
    record,
    C.Loop.make({
      constellationId: CID,
      taskId: L,
      action: LoopAction.cases.End.make({ reason: null }),
    })
  );

  expect(codes(ended, tighten(count("medium")))).toEqual(["E-LOOP-STATE"]);
});

test("a later edit of the Loop's Task keeps the tightened bar", () => {
  const tightened = apply(firstRound(count("high")).record, tighten(count("medium")));
  const { revision } = tightened.graph.tasks.find((t) => t.id === L)!;

  const edited = apply(
    tightened,
    C.Plan.make({
      constellationId: CID,
      operations: [
        PlanOperation.cases.Edit.make({
          taskId: L,
          revision,
          task: { title: "Until no Medium" },
        }),
      ],
    })
  );

  expect(loopOf(edited.graph, L)?.until).toEqual(count("medium"));
});

test("a count is said against the Round before only when both read the same Severities", () => {
  expect(readingText(countReading("medium"), countReading("medium"))).toBe(
    "1 open (1 medium) · was 1"
  );
  expect(readingText(countReading("medium"), countReading("high"))).toBe("1 open (1 medium)");
});

test("a Loop tightened while its count is taken is counted again at the new bar", async () => {
  const asked: Array<Severity> = [];
  const { events } = firstRound(count("high"));

  // The Lead tightens the Loop after the first count is asked for and before it is committed.
  const counting = Layer.effect(
    LoopChecks,
    Effect.gen(function* () {
      const store = yield* EventStore;

      return {
        checkout: () => Effect.fail("a count needs no checkout"),
        head: () => Effect.succeed(null),
        timeoutMs: 1000,
        count: (_graph, of) =>
          Effect.gen(function* () {
            asked.push(of.severity);

            if (asked.length === 1)
              yield* store
                .commit({
                  commandId: CommandId.make("tighten"),
                  decide: (model) =>
                    Effect.succeed([
                      ...decideConstellation(
                        model.constellations.get(CID),
                        tighten(count("medium")),
                        ctx()
                      ).events,
                    ]),
                })
                .pipe(Effect.orDie);

            return countOpen(OPEN, of);
          }),
      };
    })
  );

  const store = EventStore.layerSqlite(":memory:");

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const db = yield* EventStore;

        yield* db.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.SessionCreated.make({
                session: fixtureSession(LEAD, WS, "codex", "gpt-6.1-sol"),
              }),
              ...events,
            ]),
        });
        const feed = yield* db.subscribe({ includeConstellation: true });

        yield* (yield* LoopRunner).refresh(CID);
        yield* feed.pipe(
          Stream.filter(
            (item) =>
              Predicate.isTagged(item, "Event") &&
              Predicate.isTagged(item.envelope.event, "LoopChecked")
          ),
          Stream.runHead
        );

        expect(loopOf((yield* db.model).constellations.get(CID)!.graph, L)).toMatchObject({
          status: "running",
          round: 2,
        });
        expect(asked).toEqual(["high", "medium"]);
      })
    ).pipe(
      Effect.provide(
        loopRunnerLayer.pipe(
          Layer.provide(counting),
          Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
          Layer.provideMerge(store)
        )
      )
    )
  );
});
