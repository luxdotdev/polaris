import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { expect } from "bun:test";
import {
  Attempt,
  Constellation,
  HostId,
  RemoteWorkerAssignment,
  TaskDefinition,
  TaskId,
  TaskSweep,
  type SessionId,
} from "@polaris/protocol";
import { Context, Effect, Layer, Struct } from "effect";
import { HOST, planned } from "../../engine/constellation.testing.ts";
import { tempDir } from "../../engine/testing.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import { HostResources } from "../../resources/service.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationHarness } from "../composition/attachments.ts";
import { ConstellationOwner } from "../runtime.ts";
import { RemoteWorkers } from "../transfers/assignments.ts";
import { remoteWorkingAttemptsLayer } from "../transfers/remoteWorking.ts";
import { TransferStorage } from "../transfers/storage.ts";

export const paired = new TaskDefinition({
  id: TaskId.make("S1"),
  kind: "task",
  title: "Review the parser",
  deps: [],
  brief: "Compare what each worker checked.",
  sweep: TaskSweep.cases.Paired.make({
    scope: "parser",
    pairs: [
      { harness: "claude", model: "sonnet" },
      { harness: "codex", model: "gpt-5.3-codex-spark" },
    ],
  }),
});

export const loadLegacyHold = Effect.fnUntraced(function* (filename: string) {
  yield* Effect.scoped(Layer.build(EventStore.layerSqlite(filename)));
  using db = new Database(filename);
  db.exec(readFileSync(new URL("./fixtures/legacyQuotaHold.sql", import.meta.url), "utf8"));
});

export const retiredMirror = Effect.fnUntraced(function* (attempt: Attempt) {
  const layers = Layer.mergeAll(
    TransferStorage.layer(join(tempDir(), "transfers.sqlite")),
    McpTokens.layer(join(tempDir(), "tokens.sqlite")),
    Layer.mock(HostResources)({}),
    Layer.succeed(ConstellationOwner)(HOST)
  );

  const services = yield* Layer.build(layers);
  const storage = Context.get(services, TransferStorage);

  const retired = RemoteWorkerAssignment.make({
    graph: Constellation.make(
      Struct.assign(planned([paired]).graph, {
        hostId: HostId.make("remote-owner"),
        state: "running" as const,
        attempts: [Attempt.make(Struct.assign(attempt, { state: "lost" as const }))],
      })
    ),
    attemptId: attempt.id,
    repoPath: "/tmp",
  });

  yield* storage.assign(retired);
  const unused = () => Effect.die("a retired remote assignment must not run");

  const mount = Effect.gen(function* () {
    const workers = yield* Layer.build(
      remoteWorkingAttemptsLayer({
        prepare: unused,
        start: unused,
        resume: unused,
        failed: unused,
      }).pipe(Layer.provide(Layer.succeedContext(services)))
    );

    yield* Context.get(workers, RemoteWorkers).assigned(retired);
    expect(
      (yield* storage.assignmentsForSession(attempt.sessionId)).map((a) => a.attemptId)
    ).toEqual([attempt.id]);
  });

  // Older Engines consulted this callback for remote history; supply their real persisted index.
  const harness = {
    ...(yield* ConstellationHarness),
    workerHistory: (id: SessionId) => storage.hasAssignmentsForSession?.(id) !== false,
  };

  return { harness, mount };
});
