import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  AutoArchiveSettings,
  CommandId,
  ConstellationCommand,
  ConstellationId,
  type ConstellationState,
  HostId,
  SetConstellationStateAction,
} from "@polaris/protocol";
import { Effect, Layer, Predicate } from "effect";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { McpTokens } from "../mcp/tokens.ts";
import { CID, HOST, LEAD, WS, runtime, seed } from "../mcp/tools/eval.fixture.ts";
import { archiveCompletedConstellations, constellationsDueForArchive } from "./autoArchive.ts";
import { ConstellationDefaultsPath } from "./defaults.ts";
import { ConstellationOwner, ConstellationRuntime } from "./runtime.ts";
import { Constellations } from "./service.ts";

const DAY = 24 * 60 * 60 * 1000;

const NOW = Date.parse("2026-12-10T00:00:00.000Z");

const WEEK = AutoArchiveSettings.make({ afterDays: 7 });

const graph = (id: string, state: ConstellationState, daysIdle: number, hostId: HostId = HOST) => ({
  id: ConstellationId.make(id),
  hostId,
  state,
  updatedAt: new Date(NOW - daysIdle * DAY).toISOString(),
});

test("only completed graphs this Host owns, idle past afterDays, are due; oldest first", () => {
  const graphs = [
    graph("recent", "completed", 6.9),
    graph("done-8", "completed", 8),
    graph("done-30", "completed", 30),
    graph("elsewhere", "completed", 30, HostId.make("other-host")),
    ...(["planning", "running", "paused", "archived"] as const).map((state) =>
      graph(state, state, 30)
    ),
  ];

  expect(constellationsDueForArchive(graphs, HOST, WEEK, NOW).map((g) => g.id)).toEqual([
    ConstellationId.make("done-30"),
    ConstellationId.make("done-8"),
  ]);

  expect(
    constellationsDueForArchive(graphs, HOST, AutoArchiveSettings.make({ afterDays: null }), NOW)
  ).toEqual([]);
});

const layerFor = (root: string) =>
  Constellations.layer.pipe(
    Layer.provideMerge(
      Layer.effect(ConstellationRuntime, runtime(root, [])).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            EventStore.layerSqlite(join(root, "store.sqlite")),
            McpTokens.layer(join(root, "tokens.sqlite"))
          )
        )
      )
    ),
    Layer.provide(Layer.succeed(ConstellationOwner)(HOST)),
    Layer.provide(Layer.succeed(ConstellationDefaultsPath)(join(root, "defaults.json")))
  );

const C = ConstellationCommand.cases;

const A = SetConstellationStateAction.cases;

test("a completed Constellation archives through SetState once afterDays pass, and only once", async () => {
  const root = newTempDir("polaris-eng1259-", { short: true });

  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* seed(root);
        const commands = yield* Constellations;
        const store = yield* EventStore;
        const user = { kind: "user" } as const;
        let n = 0;

        const send = (input: ConstellationCommand) =>
          commands.command(user, CommandId.make(`cmd-${++n}`), input);

        yield* send(
          C.Plan.make({
            constellationId: CID,
            start: { name: "Phase 1", workspaceId: WS, leadSessionId: LEAD },
            operations: [],
          })
        );
        yield* send(C.SetState.make({ constellationId: CID, action: A.Resume.make({}) }));
        yield* send(C.SetState.make({ constellationId: CID, action: A.Complete.make({}) }));

        const read = Effect.map(store.model, (model) => model.constellations.get(CID)!.graph);
        const completedAt = Date.parse((yield* read).updatedAt);

        const sweep = archiveCompletedConstellations(
          commands,
          Effect.map(read, (g) => [g]),
          HOST
        );

        yield* sweep(WEEK, completedAt + 6 * DAY);
        expect((yield* read).state).toBe("completed");

        yield* sweep(AutoArchiveSettings.make({ afterDays: null }), completedAt + 30 * DAY);
        expect((yield* read).state).toBe("completed");

        yield* sweep(WEEK, completedAt + 7 * DAY);
        expect((yield* read).state).toBe("archived");
        const sequence = (yield* store.model).sequence;
        yield* sweep(WEEK, completedAt + 8 * DAY);
        expect((yield* store.model).sequence).toBe(sequence);

        const events = yield* store.readConstellationEvents({
          constellationId: CID,
          after: 0,
          upTo: sequence,
        });

        const archived = events.findLast(
          (e) =>
            Predicate.isTagged(e.event, "ConstellationStateChanged") && e.event.state === "archived"
        );

        expect(archived?.commandId).toStartWith(`auto-archive:${CID}:`);
      }).pipe(Effect.provide(layerFor(root)))
    );
  } finally {
    removeTempDir(root);
  }
});
