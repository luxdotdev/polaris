import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { ConstellationSettings, PlanOperation } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { CID, WS, task } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationDefaultsPath, setDefaults } from "../../constellation/defaults.ts";
import { Constellations } from "../../constellation/service.ts";
import { LEAD, NAV, seed, withStore } from "../../constellation/navigator/navigator.testing.ts";
import { McpBinding } from "../binding.ts";
import { constellationTools } from "./index.ts";
import type { BoundTool, ConstellationCommands, McpToolResult } from "./shared.ts";

const binding = McpBinding.cases.Plain.make({
  sessionId: NAV,
  constellationId: CID,
  workspaceId: WS,
});

const add = Schema.encodeSync(PlanOperation)(PlanOperation.cases.Add.make({ task: task() }));

/** Calls `plan` on a Plain session's catalog, with the Host's Navigator setting on. Tools run on
 * their own runtime, so each command carries the test's defaults path. */
const withPlan = (
  body: (
    plan: (input: Parameters<BoundTool["call"]>[0]) => Promise<McpToolResult>,
    schema: BoundTool["inputSchema"]
  ) => Effect.Effect<unknown, unknown, EventStore | Constellations>
) =>
  withStore((run, _ran, dir) => {
    const path = join(dir, "settings.json");

    return run(
      Effect.gen(function* () {
        yield* seed;
        yield* setDefaults(ConstellationSettings.make({ navigator: true, branchPrefix: "nav/" }));
        const graphs = yield* Constellations;

        const commands: ConstellationCommands = {
          command: (caller, id, command) =>
            graphs
              .command(caller, id, command)
              .pipe(Effect.provideService(ConstellationDefaultsPath, path)),
          status: graphs.status,
          resolve: graphs.resolve,
          logbook: graphs.logbook,
        };

        const plan = constellationTools(binding, commands).find((tool) => tool.name === "plan");

        if (plan === undefined) return yield* Effect.die("no plan tool");

        return yield* body((input) => plan.call(input), plan.inputSchema);
      }).pipe(Effect.provideService(ConstellationDefaultsPath, path))
    );
  });

/** The plan tool's JSON Schema, as far as its start's fields. */
const decodeStart = Schema.decodeUnknownSync(
  Schema.Struct({
    properties: Schema.Struct({
      start: Schema.Struct({ properties: Schema.Record(Schema.String, Schema.Json) }),
    }),
  })
);

const text = (result: McpToolResult) => result.content.map((c) => c.text).join("\n");

describe("plan start under the Host's Navigator setting", () => {
  test("the refusal's fix names only fields plan's start accepts", async () => {
    const outcome = await withPlan((plan, inputSchema) =>
      Effect.promise(async () => {
        const refused = await plan({ start: { name: "Importer" }, operations: [add] });

        const accepted = Object.keys(decodeStart(inputSchema).properties.start.properties);

        const fix =
          text(refused)
            .split("\n")
            .find((line) => line.startsWith("Fix:")) ?? "";

        const named = [
          ...[...fix.matchAll(/start \{ ([^}]*) \}/g)].flatMap((m) => m[1]!.split(", ")),
          ...[...fix.matchAll(/start\.(\w+)/g)].map((m) => m[1]!),
        ];

        return {
          isError: refused.isError,
          code: refused.structuredContent?.findings?.[0]?.code,
          named: named.length > 0,
          unknown: named.filter((field) => !accepted.includes(field)),
          bothWays: fix.includes("brief") && fix.includes("navigator: false"),
        };
      })
    );

    expect(outcome).toEqual({
      isError: true,
      code: "E-NAVIGATOR-GRAPH",
      named: true,
      unknown: [],
      bothWays: true,
    });
  });

  test("a start with brief and no workspaceId hands the brief to the new Lead", async () => {
    const outcome = await withPlan((plan) =>
      Effect.gen(function* () {
        const result = yield* Effect.promise(() =>
          plan({
            start: { name: "Importer", brief: "Build the CSV importer: A1 parses rows." },
            operations: [],
          })
        );

        const store = yield* EventStore;
        const turns = yield* store.readTurns({ sessionId: LEAD, beforeIndex: null, limit: null });
        const graph = (yield* store.model).constellations.get(CID)?.graph;

        return {
          isError: result.isError ?? false,
          prompts: turns.map((t) => t.prompt),
          lead: graph?.leadSessionId,
          navigator: graph?.navigatorSessionId,
          workspace: graph?.workspaceId,
        };
      })
    );

    expect(outcome).toEqual({
      isError: false,
      prompts: ["Build the CSV importer: A1 parses rows."],
      lead: LEAD,
      navigator: NAV,
      workspace: WS,
    });
  });

  test("navigator: false leads it yourself with the operations, keeping the Host's other defaults", async () => {
    const outcome = await withPlan((plan) =>
      Effect.gen(function* () {
        const result = yield* Effect.promise(() =>
          plan({ start: { name: "Importer", settings: { navigator: false } }, operations: [add] })
        );

        const graph = (yield* (yield* EventStore).model).constellations.get(CID)?.graph;

        return {
          isError: result.isError ?? false,
          lead: graph?.leadSessionId,
          tasks: graph?.tasks.map((t) => t.id),
          prefix: graph?.settings.branchPrefix,
        };
      })
    );

    expect(outcome).toEqual({ isError: false, lead: NAV, tasks: [task().id], prefix: "nav/" });
  });
});
