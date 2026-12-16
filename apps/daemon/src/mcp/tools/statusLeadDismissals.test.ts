/** V-377: status paths never drop a Lead's dismissals on clipping or plain status reads (ENG-1623). */
import { expect, test } from "bun:test";
import {
  CommandId,
  ConstellationCommand,
  CountSource,
  DomainEvent,
  ExitCondition,
  LoopReading,
  PlanOperation,
  SetConstellationStateAction,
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
import { leadDismissedLog } from "../../vulnerabilities/leadDismissed.testing.ts";
import { McpBinding } from "../binding.ts";
import { constellationTools } from "./index.ts";
import { TEXT_CAP } from "./shared.ts";

const layer = () =>
  Constellations.layer.pipe(
    Layer.provideMerge(EventStore.layerSqlite(":memory:")),
    Layer.provide(Layer.succeed(ConstellationOwner)(HOST))
  );

const cmdId = () => CommandId.make(crypto.randomUUID());

const lead = { kind: "session" as const, sessionId: LEAD };

const binding = McpBinding.cases.Lead.make({ sessionId: LEAD, constellationId: CID });

const startGraph = (operations: ReadonlyArray<PlanOperation> = []) =>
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

    const graphs = yield* Constellations;
    yield* graphs.command(
      lead,
      cmdId(),
      C.Plan.make({
        constellationId: CID,
        start: { workspaceId: WS, name: "Phase 1", leadSessionId: LEAD },
        operations,
      })
    );
  });

interface StatusInput {
  readonly since?: number;
  readonly task?: string;
  readonly openOnly?: boolean;
  readonly json?: boolean;
  readonly graph?: boolean;
}

const callStatus = (input: StatusInput) =>
  Effect.gen(function* () {
    const graphs = yield* Constellations;
    const tool = constellationTools(binding, graphs).find((entry) => entry.name === "status")!;

    const result = yield* Effect.promise(() =>
      tool.call(Schema.decodeUnknownSync(Schema.Json)(input))
    );

    return result.content.map((part) => part.text).join("\n");
  });

const taskOp = (id: string, title = id) =>
  PlanOperation.cases.Add.make({
    task: new TaskDefinition({ id: TaskId.make(id), kind: "task", title, brief: "Work" }),
  });

test("V-377: clipped status { since } keeps the Lead's dismissals within TEXT_CAP", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* startGraph([taskOp("T1")]);
      const graphs = yield* Constellations;
      const store = yield* EventStore;

      yield* graphs.command(
        lead,
        cmdId(),
        ConstellationCommand.cases.SetState.make({
          constellationId: CID,
          action: SetConstellationStateAction.cases.Resume.make({}),
        })
      );

      const since = (yield* store.model).constellations.get(CID)!.graph.revision;

      // Push changes well past TEXT_CAP (16,000 chars) before completion.
      yield* store.commit({
        commandId: null,
        decide: (model) => {
          const base = model.constellations.get(CID)!.graph.revision;

          return Effect.succeed([
            ...Array.from({ length: 160 }, (_, i) =>
              DomainEvent.cases.LogbookNoted.make({
                constellationId: CID,
                revision: base + i + 1,
                id: `n-${i}`,
                taskId: TaskId.make("T1"),
                attemptId: null,
                author: "lead",
                text: `Checkpoint ${i}: ${"z".repeat(140)}`,
              })
            ),
            ...leadDismissedLog(WS, CID, LEAD, ["Guarded by the proxy rate limit."]),
          ]);
        },
      });

      yield* graphs.command(
        lead,
        cmdId(),
        ConstellationCommand.cases.SetState.make({
          constellationId: CID,
          action: SetConstellationStateAction.cases.Complete.make({}),
        })
      );

      for (const input of [{ since }, { since, json: true }]) {
        const text = yield* callStatus(input);

        expect(text.length).toBeLessThanOrEqual(TEXT_CAP);
        expect(text).toContain("more lines left out");
        expect(text).toContain("Dismissed by the lead, not the user (1):");
        expect(text).toContain('V-1 (High, False positive): "Guarded by the proxy rate limit."');
      }
    }).pipe(Effect.provide(layer()))
  );
});

test("V-377: plain status after completion lists the Lead's dismissals, both unclipped and clipped", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const manyTasks = Array.from({ length: 220 }, (_, i) =>
        taskOp(`T${i}`, `Task ${i} with a long descriptive title ${"w".repeat(60)}`)
      );

      yield* startGraph(manyTasks);
      const graphs = yield* Constellations;
      const store = yield* EventStore;

      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed(leadDismissedLog(WS, CID, LEAD, ["Only used in unit fixtures."])),
      });

      for (const action of [
        SetConstellationStateAction.cases.Resume.make({}),
        SetConstellationStateAction.cases.Complete.make({}),
      ])
        yield* graphs.command(
          lead,
          cmdId(),
          ConstellationCommand.cases.SetState.make({ constellationId: CID, action })
        );

      // Plain status (clipped because of 220 tasks) and narrowed single-task status (unclipped).
      const clipped = yield* callStatus({});

      expect(clipped.length).toBeLessThanOrEqual(TEXT_CAP);
      expect(clipped).toContain("more lines left out");
      expect(clipped).toContain("Dismissed by the lead, not the user (1):");
      expect(clipped).toContain('V-1 (High, False positive): "Only used in unit fixtures."');

      const single = yield* callStatus({ task: "T0" });

      expect(single).not.toContain("more lines left out");
      expect(single).toContain("Dismissed by the lead, not the user (1):");
      expect(single).toContain('V-1 (High, False positive): "Only used in unit fixtures."');
    }).pipe(Effect.provide(layer()))
  );
});

test("V-377: plain status and status { since } keep an exited Loop's Lead dismissals even when clipped", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const loopId = TaskId.make("L1");

      const manyTasks = [
        ...Array.from({ length: 220 }, (_, i) =>
          taskOp(`T${i}`, `Task ${i} with a long descriptive title ${"q".repeat(60)}`)
        ),
        PlanOperation.cases.Add.make({
          task: new TaskDefinition({
            id: loopId,
            kind: "task",
            title: "Security loop",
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
            id: TaskId.make("L1A"),
            kind: "task",
            title: "Sweep",
            brief: "Sweep",
            parent: loopId,
          }),
        }),
      ];

      yield* startGraph(manyTasks);
      const store = yield* EventStore;
      const since = (yield* store.model).constellations.get(CID)!.graph.revision;

      const reading = LoopReading.cases.Count.make({
        count: 0,
        breakdown: [],
        summary: null,
        leadDismissed: [
          {
            id: VulnerabilityId.make("V-9"),
            severity: "critical",
            reason: "mitigated",
            note: "Mitigated at the edge.",
            reopened: false,
          },
        ],
      });

      yield* store.commit({
        commandId: null,
        decide: (model) => {
          const base = model.constellations.get(CID)!.graph.revision;

          return Effect.succeed([
            ...Array.from({ length: 160 }, (_, i) =>
              DomainEvent.cases.LogbookNoted.make({
                constellationId: CID,
                revision: base + i + 1,
                id: `loop-n-${i}`,
                taskId: TaskId.make("T0"),
                attemptId: null,
                author: "lead",
                text: `Loop checkpoint ${i}: ${"y".repeat(140)}`,
              })
            ),
            DomainEvent.cases.LoopChecked.make({
              constellationId: CID,
              revision: base + 161,
              taskId: loopId,
              round: 1,
              reading,
              met: true,
              at: AT,
              after: null,
              basis: { attempts: [], head: null },
              runId: null,
            }),
            DomainEvent.cases.LoopExited.make({
              constellationId: CID,
              revision: base + 162,
              taskId: loopId,
              round: 1,
              at: AT,
            }),
          ]);
        },
      });

      const plain = yield* callStatus({});

      expect(plain.length).toBeLessThanOrEqual(TEXT_CAP);
      expect(plain).toContain("more lines left out");
      expect(plain).toContain("Dismissed by the lead, not the user (1):");
      expect(plain).toContain('V-9 (Critical, Mitigated): "Mitigated at the edge."');

      const incremental = yield* callStatus({ since });

      expect(incremental.length).toBeLessThanOrEqual(TEXT_CAP);
      expect(incremental).toContain("more lines left out");
      expect(incremental).toContain("Dismissed by the lead, not the user (1):");
      expect(incremental).toContain('V-9 (Critical, Mitigated): "Mitigated at the edge."');
    }).pipe(Effect.provide(layer()))
  );
});

test("V-398: set_state Complete lists a Critical dismissed before 20 Lows and counts the Low left out", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* startGraph([taskOp("T1")]);
      const graphs = yield* Constellations;
      const store = yield* EventStore;
      const notes = Array.from({ length: 21 }, (_, i) => `Dismissal ${i + 1}.`);
      const severities = ["critical" as const, ...notes.slice(1).map(() => "low" as const)];

      yield* store.commit({
        commandId: null,
        decide: () => Effect.succeed(leadDismissedLog(WS, CID, LEAD, notes, severities)),
      });

      const setState = constellationTools(binding, graphs).find((t) => t.name === "set_state")!;

      const call = (action: SetConstellationStateAction) =>
        Effect.promise(() =>
          setState.call(
            Schema.decodeUnknownSync(Schema.Json)({
              action: Schema.encodeSync(SetConstellationStateAction)(action),
            })
          )
        ).pipe(Effect.map((result) => result.content.map((part) => part.text).join("\n")));

      yield* call(SetConstellationStateAction.cases.Resume.make({}));
      const completed = yield* call(SetConstellationStateAction.cases.Complete.make({}));

      expect(completed).toContain("Dismissed by the lead, not the user (21):");
      expect(completed).toContain('V-1 (Critical, False positive): "Dismissal 1."');
      expect(completed).toContain("… and 1 more left out (1 Low): ");

      const plain = yield* callStatus({});

      expect(plain).toContain('V-1 (Critical, False positive): "Dismissal 1."');
      expect(plain).toContain("… and 1 more left out (1 Low): ");
    }).pipe(Effect.provide(layer()))
  );
});
