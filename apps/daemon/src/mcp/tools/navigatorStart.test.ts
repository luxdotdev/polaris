import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  ConstellationId,
  ConstellationSettings,
  HarnessAvailability,
  HarnessSelection,
  HostHarnesses,
  Model,
  ModelId,
  PlanOperation,
} from "@polaris/protocol";
import { Effect, Layer, Schema, Stream } from "effect";
import { AT, CID, WS, task } from "../../engine/constellation.testing.ts";
import { Availability } from "../../harness/availability/Availability.ts";
import { HarnessError } from "../../harness/HarnessDriver.ts";
import { HarnessRegistry } from "../../services.ts";
import { makeFakeDriver } from "../../engine/testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import {
  ConstellationDefaultsPath,
  getDefaults,
  setDefaults,
} from "../../constellation/defaults.ts";
import { Constellations } from "../../constellation/service.ts";
import { LEAD, NAV, seed, withStore } from "../../constellation/navigator/navigator.testing.ts";
import { McpBinding } from "../binding.ts";
import { constellationTools } from "./index.ts";
import type { BoundTool, ConstellationCommands, McpToolResult } from "./shared.ts";

const plain = McpBinding.cases.Plain.make({
  sessionId: NAV,
  constellationId: CID,
  workspaceId: WS,
});

const add = Schema.encodeSync(PlanOperation)(PlanOperation.cases.Add.make({ task: task() }));

const BACKEND = new HarnessSelection({ harness: "codex", model: ModelId.make("sol") });

const UI = new HarnessSelection({ harness: "claude", model: ModelId.make("opus") });

/** The Host's defaults: Navigator on, a branch prefix, and backend and UI selections. */
const hostDefaults = ConstellationSettings.make({
  navigator: true,
  branchPrefix: "nav/",
  backend: BACKEND,
  ui: UI,
});

type Plan = (
  input: Parameters<BoundTool["call"]>[0],
  binding?: McpBinding
) => Promise<McpToolResult>;

/** Calls `plan` on a session's catalog (Plain by default) against those defaults. Tools run on
 * their own runtime, so the commands carry the test's defaults path. */
const withPlan = <A>(
  body: (
    plan: Plan,
    schema: BoundTool["inputSchema"]
  ) => Effect.Effect<A, unknown, EventStore | Constellations>,
  defaults: ConstellationSettings = hostDefaults,
  harnesses?: Layer.Layer<Availability | HarnessRegistry>
) =>
  withStore((run, _ran, dir) => {
    const path = join(dir, "settings.json");

    return run(
      Effect.gen(function* () {
        yield* seed;
        yield* setDefaults(defaults);
        const graphs = yield* Constellations;

        const commands: ConstellationCommands = {
          command: (caller, id, command) =>
            graphs
              .command(caller, id, command)
              .pipe(Effect.provideService(ConstellationDefaultsPath, path)),
          status: graphs.status,
          resolve: graphs.resolve,
          logbook: graphs.logbook,
          defaults: getDefaults.pipe(Effect.provideService(ConstellationDefaultsPath, path)),
        };

        const planOf = (binding: McpBinding) =>
          constellationTools(binding, commands).find((tool) => tool.name === "plan");

        const plan = planOf(plain);

        if (plan === undefined) return yield* Effect.die("no plan tool");

        return yield* body(
          (input, binding = plain) => planOf(binding)?.call(input) ?? Promise.reject(binding),
          plan.inputSchema
        );
      }).pipe(Effect.provideService(ConstellationDefaultsPath, path))
    );
  }, harnesses);

const graphOf = (id: ConstellationId) =>
  Effect.gen(function* () {
    return (yield* (yield* EventStore).model).constellations.get(id)?.graph;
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

  test.each([
    {
      name: "uses the newly ready Harness",
      ready: true,
      override: false,
      harness: "codex",
      model: null,
    },
    {
      name: "uses a compatible model on the same Harness",
      ready: false,
      override: false,
      harness: "claude",
      model: "sonnet",
    },
    {
      name: "keeps the Host's override despite a ready Harness",
      ready: true,
      override: true,
      harness: "claude",
      model: "opus",
    },
  ])("bound plan $name for the committed Lead", async (c) => {
    let codexReady = false;

    const driver = {
      ...makeFakeDriver("claude").driver,
      validatePermissionMode: ({ model }: { model: string | null }) =>
        model === "haiku"
          ? Effect.fail(
              new HarnessError({
                harness: "claude",
                message: "Haiku does not support auto mode",
              })
            )
          : Effect.void,
      listModels: Effect.succeed(
        ["haiku", "sonnet"].map((id) =>
          Model.make({
            id,
            name: id,
            description: null,
            efforts: [],
            defaultEffort: null,
            isDefault: false,
          })
        )
      ),
    };

    const report = () =>
      HostHarnesses.make({
        checkedAt: AT,
        harnesses: [
          HarnessAvailability.make({
            harness: "codex",
            status: codexReady ? "ready" : "needs-sign-in",
            version: null,
            minVersion: "0.0.0",
            olderThanTested: null,
            signInKind: null,
            detail: null,
            signInArgv: null,
            permissionModes: ["auto"],
          }),
        ],
      });

    const harnesses = Layer.merge(
      Layer.succeed(Availability)({ get: () => Effect.sync(report), changes: Stream.empty }),
      Layer.succeed(HarnessRegistry)({
        get: () => Effect.succeed(driver),
        all: Effect.succeed([driver]),
      })
    );

    const defaults = ConstellationSettings.make({
      navigator: true,
      navigatorLead: c.override ? UI : null,
    });

    await withPlan(
      (plan) =>
        Effect.gen(function* () {
          // Change readiness after the service is constructed: a start needs the current Host report.
          codexReady = c.ready;

          const result = yield* Effect.promise(() =>
            plan({
              start: {
                name: "Importer",
                settings: c.override
                  ? { navigator: true }
                  : { navigator: true, navigatorLead: null },
              },
              operations: [],
            })
          );

          expect(result.isError ?? false).toBe(false);
          const model = yield* (yield* EventStore).model;
          expect(model.constellations.get(CID)?.graph).toMatchObject({
            navigatorSessionId: NAV,
            leadSessionId: LEAD,
          });
          expect(model.sessions.get(NAV)?.session).toMatchObject({
            harness: "claude",
            model: "opus",
          });
          expect(model.sessions.get(LEAD)?.session).toMatchObject({
            harness: c.harness,
            model: c.model,
            permissionMode: "auto",
          });
        }),
      defaults,
      harnesses
    );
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
        const graph = yield* graphOf(CID);

        return {
          isError: result.isError ?? false,
          prompts: turns.map((t) => t.prompt),
          lead: graph?.leadSessionId,
          navigator: graph?.navigatorSessionId,
          workspace: graph?.workspaceId,
        };
      })
    );

    expect(outcome).toMatchObject({ isError: false, lead: LEAD, navigator: NAV, workspace: WS });
    expect(outcome.prompts).toHaveLength(1);
    expect(outcome.prompts[0]).toContain("Build the CSV importer: A1 parses rows.");
    expect(outcome.prompts[0]).toContain("Ask for user decisions with the Polaris ask tool.");
  });

  test.each([
    {
      name: "navigator: false leads it yourself and keeps every other default",
      settings: { navigator: false },
      backend: BACKEND,
    },
    {
      name: "an explicit null clears only that selection",
      settings: { navigator: false, backend: null },
      backend: null,
    },
  ])("$name", async (c) => {
    const outcome = await withPlan((plan) =>
      Effect.gen(function* () {
        const result = yield* Effect.promise(() =>
          plan({ start: { name: "Importer", settings: c.settings }, operations: [add] })
        );

        const graph = yield* graphOf(CID);

        return {
          isError: result.isError ?? false,
          lead: graph?.leadSessionId,
          tasks: graph?.tasks.map((t) => t.id),
          settings: graph && [
            graph.settings.branchPrefix,
            graph.settings.backend,
            graph.settings.ui,
          ],
        };
      })
    );

    expect(outcome).toEqual({
      isError: false,
      lead: NAV,
      tasks: [task().id],
      settings: ["nav/", c.backend, UI],
    });
  });

  test("a Lead starts its next Constellation with only a name, in the Workspace it led", async () => {
    const NEXT = ConstellationId.make("c2");

    const outcome = await withPlan(
      (plan) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => plan({ start: { name: "First" }, operations: [] }));

          const lead = McpBinding.cases.Lead.make({
            sessionId: NAV,
            constellationId: CID,
            next: NEXT,
          });

          const result = yield* Effect.promise(() =>
            plan({ start: { name: "Second" }, operations: [] }, lead)
          );

          const graph = yield* graphOf(NEXT);

          return [result.isError ?? false, graph?.workspaceId, graph?.leadSessionId];
        }),
      ConstellationSettings.make({ navigator: false })
    );

    expect(outcome).toEqual([false, WS, NAV]);
  });
});
