import { expect, test } from "bun:test";
import {
  CommandId,
  DomainEvent,
  type HarnessKind,
  PreparedWorktree,
  SessionId,
  WorkerPlacement,
} from "@polaris/protocol";
import { Effect, Layer, Result } from "effect";
import { HOST, LEAD, planned } from "../../engine/constellation.testing.ts";
import { decideSession } from "../../engine/session.ts";
import { makeFakeDriver } from "../../engine/testing.ts";
import { driverCapabilities } from "../../harness/capabilities.ts";
import { HarnessError } from "../../harness/HarnessDriver.ts";
import { HarnessRegistry } from "../../services.ts";
import { EventStore } from "../../store/EventStore.ts";
import { patchSession } from "../../store/model.ts";
import { session } from "../delivery/testing.ts";
import { WorktreeSetupService } from "../setup/index.ts";
import { prepareSession } from "./prepare.ts";

const REFUSALS: Array<{
  readonly harness: "claude" | "cursor";
  readonly mode: "auto" | "supervised";
  readonly model: string;
  readonly message: string;
  readonly timedOut?: true;
}> = [
  {
    harness: "claude",
    mode: "auto",
    model: "haiku",
    message: "Claude model haiku does not support the auto permission mode.",
  },
  {
    harness: "cursor",
    mode: "supervised",
    model: "composer-2",
    message: "Cursor CLI applies edits without asking: pick auto-edits, auto, full access or plan.",
  },
  {
    harness: "claude",
    mode: "auto",
    model: "sonnet",
    message: "Checking Claude's auto permission mode timed out.",
    timedOut: true,
  },
];

test.each(REFUSALS)(
  "an inherited $mode the $harness Harness refuses stops dispatch before Session registration or Attempt creation",
  async (refused) => {
    let checked = 0;

    const driver = {
      ...makeFakeDriver(refused.harness, { constellations: true }).driver,
      validatePermissionMode: (requested: { permissionMode: string; model: string | null }) => {
        checked++;
        expect(requested.permissionMode).toBe(refused.mode);
        expect(requested.model).toBe(refused.model);

        return Effect.fail(
          new HarnessError({
            harness: refused.harness,
            message: refused.message,
            timedOut: refused.timedOut,
          })
        );
      },
    };

    const registry = Layer.succeed(HarnessRegistry)({
      get: () => Effect.succeed(driver),
      all: Effect.succeed([driver]),
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const graph = planned().graph;

        const lead = patchSession(session(LEAD), {
          harness: refused.harness,
          model: "sonnet",
          permissionMode: refused.mode,
        });

        yield* store.commit({
          commandId: CommandId.make("seed"),
          decide: () =>
            Effect.succeed([
              ...decideSession(undefined, { type: "session.fork", session: lead }).events,
              DomainEvent.cases.ConstellationStarted.make({
                constellationId: graph.id,
                revision: graph.revision,
                constellation: graph,
              }),
            ]),
        });

        const result = yield* Effect.result(
          prepareSession(
            {
              key: "dispatch:T4",
              graph,
              task: graph.tasks[0]!,
              previous: null,
              placement: WorkerPlacement.cases.New.make({
                hostId: HOST,
                selection: { harness: refused.harness, model: refused.model },
              }),
              worktree: new PreparedWorktree({
                repoPath: "/tmp/repo",
                worktree: "/tmp/repo.worker",
                branch: "worker",
                base: "base",
                managed: true,
                managedBranch: true,
              }),
            },
            HOST
          )
        );

        expect(Result.isFailure(result)).toBe(true);

        if (Result.isFailure(result)) {
          expect(result.failure.findings[0]?.code).toBe("E-HARNESS-PERMISSIONS");
          expect(result.failure.findings[0]?.message).toBe(refused.message);
          // The fix names no one Harness's terms.
          expect(result.failure.findings[0]?.fix).not.toMatch(/claude|auto\b/i);
          // A timeout refused neither the mode nor the model: the same dispatch is worth retrying.
          expect(result.failure.findings[0]?.fix).toMatch(
            refused.timedOut ? /^Retry the same dispatch/ : /^Pick a permission mode and model/
          );
        }

        const model = yield* store.model;
        expect(model.sessions.has(SessionId.make("dispatch:T4:worker"))).toBe(false);
        expect(model.constellations.get(graph.id)?.graph.attempts).toEqual([]);
        expect(checked).toBe(1);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            registry,
            WorktreeSetupService.layer.pipe(Layer.provideMerge(EventStore.layerSqlite(":memory:")))
          )
        )
      )
    );
  }
);

const ceilingCase = (input: {
  readonly lead: "supervised" | "auto-edits" | "auto" | "full-access" | null;
  readonly worker: "supervised" | "auto-edits" | "auto" | "full-access";
  readonly remoteCeiling?: "supervised" | "auto-edits" | "auto" | "full-access";
  readonly harness?: HarnessKind;
}) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const graph = planned().graph;

      const worker = patchSession(session(SessionId.make("reused")), {
        permissionMode: input.worker,
        harness: input.harness ?? "codex",
      });

      yield* store.commit({
        commandId: CommandId.make("seed"),
        decide: () =>
          Effect.succeed([
            ...(input.lead === null
              ? []
              : decideSession(undefined, {
                  type: "session.fork",
                  session: patchSession(session(LEAD), { permissionMode: input.lead }),
                }).events),
            ...decideSession(undefined, { type: "session.fork", session: worker }).events,
            DomainEvent.cases.ConstellationStarted.make({
              constellationId: graph.id,
              revision: graph.revision,
              constellation: graph,
            }),
          ]),
      });

      const result = yield* Effect.result(
        prepareSession(
          {
            key: "dispatch:reuse",
            graph,
            task: graph.tasks[0]!,
            previous: null,
            placement: WorkerPlacement.cases.Existing.make({ sessionId: worker.id }),
            leadPermissionMode: input.remoteCeiling ?? null,
            worktree: new PreparedWorktree({
              repoPath: "/tmp",
              worktree: "/tmp",
              branch: "worker",
              base: "base",
              managed: false,
              managedBranch: false,
            }),
          },
          HOST
        )
      );

      return Result.isFailure(result) ? result.failure.findings.map((f) => f.code) : [];
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(HarnessRegistry)({
            get: (kind) =>
              Effect.succeed({
                ...makeFakeDriver(kind).driver,
                capabilities: driverCapabilities(kind),
              }),
            all: Effect.succeed([makeFakeDriver("codex").driver]),
          }),
          WorktreeSetupService.layer.pipe(Layer.provideMerge(EventStore.layerSqlite(":memory:")))
        )
      )
    )
  );

test("a reused worker Session may not run broader than the Lead; equal or narrower passes", async () => {
  expect(await ceilingCase({ lead: "supervised", worker: "full-access" })).toContain(
    "E-PERMISSION-CEILING"
  );
  expect(await ceilingCase({ lead: "auto", worker: "auto-edits" })).not.toContain(
    "E-PERMISSION-CEILING"
  );
  expect(await ceilingCase({ lead: "auto-edits", worker: "auto-edits" })).not.toContain(
    "E-PERMISSION-CEILING"
  );
  // On a worker Host the Lead's Session is absent; the owner sends its mode with the request.
  expect(await ceilingCase({ lead: null, worker: "auto", remoteCeiling: "auto-edits" })).toContain(
    "E-PERMISSION-CEILING"
  );
});

test("Auto Edits refuses even a reused supervised fx Session, locally or on a Worker Host", async () => {
  for (const ceiling of [
    { lead: "auto-edits" },
    { lead: null, remoteCeiling: "auto-edits" },
  ] as const) {
    expect(await ceilingCase({ ...ceiling, harness: "fx", worker: "supervised" })).toEqual([
      "E-HARNESS-PERMISSIONS",
    ]);
  }
});

test("a Harness without Worker support is refused before a Session or Attempt is committed", async () => {
  const driver = makeFakeDriver("fx", { constellations: false }).driver;

  const layer = Layer.mergeAll(
    Layer.succeed(HarnessRegistry)({
      get: () => Effect.succeed(driver),
      all: Effect.succeed([driver]),
    }),
    WorktreeSetupService.layer.pipe(Layer.provideMerge(EventStore.layerSqlite(":memory:")))
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const graph = planned().graph;

      const result = yield* Effect.result(
        prepareSession(
          {
            key: "dispatch:fx",
            graph,
            task: graph.tasks[0]!,
            previous: null,
            placement: WorkerPlacement.cases.New.make({
              hostId: HOST,
              selection: { harness: "fx" },
            }),
            worktree: new PreparedWorktree({
              repoPath: "/tmp/repo",
              worktree: "/tmp/repo.fx",
              branch: "fx",
              base: "base",
              managed: true,
              managedBranch: true,
            }),
          },
          HOST
        )
      );

      expect(Result.isFailure(result) && result.failure.findings[0]?.code).toBe("E-HARNESS");
      expect((yield* store.model).sessions.size).toBe(0);
    }).pipe(Effect.provide(layer))
  );
});
