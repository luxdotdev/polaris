/** V-404: status clipped to the text cap keeps every Lead-dismissal block (ENG-1623). */
import { expect, test } from "bun:test";
import {
  CommandId,
  CountSource,
  DomainEvent,
  ExitCondition,
  type LeadDismissedEntry,
  leadDismissedReading,
  LoopReading,
  PlanOperation,
  type Severity,
  TaskDefinition,
  TaskId,
  VulnerabilityId,
  Workspace,
} from "@polaris/protocol";
import { Effect, Layer, Schema } from "effect";
import { AT, C, CID, HOST, LEAD, WS } from "../../engine/constellation.testing.ts";
import { session } from "../../constellation/delivery/testing.ts";
import { Constellations } from "../../constellation/service.ts";
import { ConstellationOwner } from "../../constellation/runtime.ts";
import { EventStore } from "../../store/EventStore.ts";
import { McpBinding } from "../binding.ts";
import { constellationTools } from "./index.ts";
import { TEXT_CAP } from "./shared.ts";

const layer = () =>
  Constellations.layer.pipe(
    Layer.provideMerge(EventStore.layerSqlite(":memory:")),
    Layer.provide(Layer.succeed(ConstellationOwner)(HOST))
  );

const binding = McpBinding.cases.Lead.make({ sessionId: LEAD, constellationId: CID });

const countLoop = (id: string): ReadonlyArray<PlanOperation> => [
  PlanOperation.cases.Add.make({
    task: new TaskDefinition({
      id: TaskId.make(id),
      kind: "task",
      title: `Security loop ${id}`,
      brief: "",
      loop: {
        until: ExitCondition.cases.Count.make({
          of: CountSource.cases.OpenVulnerabilities.make({ severity: "medium" }),
          atMost: 0,
        }),
        cap: 3,
      },
    }),
  }),
  PlanOperation.cases.Add.make({
    task: new TaskDefinition({
      id: TaskId.make(`${id}A`),
      kind: "task",
      title: "Sweep",
      brief: "Sweep",
      parent: TaskId.make(id),
    }),
  }),
];

const start = (operations: ReadonlyArray<PlanOperation>) =>
  Effect.gen(function* () {
    const store = yield* EventStore;

    yield* store.commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.WorkspaceRegistered.make({
            workspace: new Workspace({
              id: WS,
              path: "/tmp",
              name: "test",
              isGitRepo: true,
              worktreeRoot: "/tmp/trees",
              hidden: false,
              registeredAt: AT,
            }),
          }),
          DomainEvent.cases.SessionCreated.make({ session: session(LEAD) }),
        ]),
    });
    yield* (yield* Constellations).command(
      { kind: "session", sessionId: LEAD },
      CommandId.make(crypto.randomUUID()),
      C.Plan.make({
        constellationId: CID,
        start: { workspaceId: WS, name: "Phase 1", leadSessionId: LEAD },
        operations,
      })
    );

    return (yield* store.model).constellations.get(CID)!.graph.revision;
  });

const entries = (
  first: number,
  count: number,
  severity: Severity,
  note: string
): ReadonlyArray<LeadDismissedEntry> =>
  Array.from({ length: count }, (_, i) => ({
    id: VulnerabilityId.make(`V-${first + i}`),
    severity,
    reason: "mitigated",
    note: `${note} ${i}`,
    reopened: false,
  }));

/** `notes` Logbook lines, then each Loop checked and exited with its Lead dismissals, in order. */
const commitRun = (
  notes: number,
  loops: ReadonlyArray<readonly [string, ReadonlyArray<LeadDismissedEntry>]>
) =>
  Effect.gen(function* () {
    const store = yield* EventStore;

    yield* store.commit({
      commandId: null,
      decide: (model) => {
        let revision = model.constellations.get(CID)!.graph.revision;
        const next = () => (revision += 1);

        return Effect.succeed([
          ...Array.from({ length: notes }, (_, i) =>
            DomainEvent.cases.LogbookNoted.make({
              constellationId: CID,
              revision: next(),
              id: `n-${i}`,
              taskId: TaskId.make("L1A"),
              attemptId: null,
              author: "lead",
              text: `Checkpoint ${i}: ${"z".repeat(140)}`,
            })
          ),
          ...loops.flatMap(([id, dismissed]) => [
            DomainEvent.cases.LoopChecked.make({
              constellationId: CID,
              revision: next(),
              taskId: TaskId.make(id),
              round: 1,
              reading: LoopReading.cases.Count.make({
                count: 0,
                breakdown: [],
                summary: null,
                ...leadDismissedReading(dismissed),
              }),
              met: true,
              at: AT,
              after: null,
              basis: { attempts: [], head: null },
              runId: null,
            }),
            DomainEvent.cases.LoopExited.make({
              constellationId: CID,
              revision: next(),
              taskId: TaskId.make(id),
              round: 1,
              at: AT,
            }),
          ]),
        ]);
      },
    });
  });

/** `count` Tasks with long titles, so plain status passes the cap too. */
const tasks = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    PlanOperation.cases.Add.make({
      task: new TaskDefinition({
        id: TaskId.make(`T${i}`),
        kind: "task",
        title: `Task ${i} with a long descriptive title ${"w".repeat(60)}`,
        brief: "Work",
      }),
    })
  );

const manyTasks = tasks(160);

/** Tasks ahead of the Loops that put L1's block just inside the head the old clip kept. */
const TREE = 106;

const status = (input: { readonly since?: number }) =>
  Effect.gen(function* () {
    const tool = constellationTools(binding, yield* Constellations).find(
      (entry) => entry.name === "status"
    )!;

    const result = yield* Effect.promise(() =>
      tool.call(Schema.decodeUnknownSync(Schema.Json)(input))
    );

    return result.content.map((part) => part.text).join("\n");
  });

test("V-404: a later Loop's Critical dismissals survive the cap behind 14 KiB of notes and an earlier Low", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const since = yield* start([...countLoop("L1"), ...countLoop("L2"), ...manyTasks]);

      yield* commitRun(70, [
        ["L1", entries(1, 1, "low", "Minor nit.")],
        ["L2", entries(10, 6, "critical", `Steered away. ${"c".repeat(200)}`)],
      ]);

      for (const input of [{ since }, {}]) {
        const text = yield* status(input);

        expect(text.length).toBeLessThanOrEqual(TEXT_CAP);
        expect(text).toContain("more lines left out");
        expect(text).toContain("V-1 (Low, Mitigated)");

        for (let n = 10; n < 16; n += 1) expect(text).toContain(`V-${n} (Critical, Mitigated)`);
      }

      expect(yield* status({ since })).toContain("L2: exited after round 1.");
    }).pipe(Effect.provide(layer()))
  );
});

test("V-404: two Count Loops whose dismissals together pass the cap keep every block and cut Lows first, said per Severity", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const since = yield* start([...countLoop("L1"), ...countLoop("L2"), ...manyTasks]);
      const long = "n".repeat(600);

      yield* commitRun(0, [
        ["L1", entries(1, 30, "low", long)],
        ["L2", entries(100, 30, "critical", long)],
      ]);

      for (const input of [{ since }, {}]) {
        const text = yield* status(input);

        expect(text.length).toBeLessThanOrEqual(TEXT_CAP);
        // Every block is there, and every Critical row the blocks print.
        expect(
          text.match(/Dismissed by the lead, not the user \(30\):/g)?.length
        ).toBeGreaterThanOrEqual(2);

        for (let n = 100; n < 120; n += 1) expect(text).toContain(`V-${n} (Critical, Mitigated)`);
      }

      // Four blocks pass the cap: every Critical row is shown, no Low is, and the cut says so.
      const changed = yield* status({ since });

      expect(changed.match(/Dismissed by the lead, not the user \(30\):/g)).toHaveLength(4);
      expect(changed).not.toContain("(Low, Mitigated)");
      expect(changed).toContain("… and 20 more cut to stay under 16000 characters (20 Low): ");
    }).pipe(Effect.provide(layer()))
  );
});

test("V-404: plain status keeps a later Loop's Critical dismissals behind a long Task tree and an earlier Low", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* start([...tasks(TREE), ...countLoop("L1"), ...countLoop("L2")]);
      yield* commitRun(0, [
        ["L1", entries(1, 1, "low", "Minor nit.")],
        ["L2", entries(10, 6, "critical", `Steered away. ${"c".repeat(200)}`)],
      ]);

      const text = yield* status({});

      expect(text.length).toBeLessThanOrEqual(TEXT_CAP);
      expect(text).toContain("more lines left out");
      expect(text).toContain("V-1 (Low, Mitigated)");

      for (let n = 10; n < 16; n += 1) expect(text).toContain(`V-${n} (Critical, Mitigated)`);
    }).pipe(Effect.provide(layer()))
  );
});
