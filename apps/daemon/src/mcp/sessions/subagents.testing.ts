import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  Command,
  DomainEvent,
  HarnessAvailability,
  HostHarnesses,
  Model,
  PlanLimit,
  SessionId,
  SessionPlacement,
  TurnItem,
  type HarnessStatus,
  type PermissionMode,
} from "@polaris/protocol";
import { Deferred, Effect, Layer, Predicate, Schedule, Schema, Stream } from "effect";
import { claudeConstellationOptions } from "../../harness/claude/constellation.ts";
import { ConstellationHarness } from "../../constellation/composition/attachments.ts";
import { attachmentProvider } from "../../constellation/composition/provider.ts";
import { ConstellationOwner } from "../../constellation/runtime.ts";
import { TransferStorage } from "../../constellation/transfers/storage.ts";
import { HOST } from "../../engine/constellation.testing.ts";
import { DEFAULT_INTERRUPT_GRACE } from "../../engine/runtime.ts";
import { Engine } from "../../engine/Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  tempDir,
  type FakeHarnessSession,
} from "../../engine/testing.ts";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- The Engine's test fakes have no Layer.
import { makeFakeDriver, makeFakes } from "../../engine/testing.ts";
import { Availability } from "../../harness/availability/Availability.ts";
import { HarnessModelLists } from "../../harness/HarnessRpcs.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { HarnessRegistry, ServiceError } from "../../services.ts";
import { hostSettings } from "../../settings/index.ts";
import { SUBAGENT_HARNESSES_KEY } from "../../subagents/spawn/preferences.ts";
import { SubagentSettingsPath } from "../../subagents/spawn/routing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { UsageIndex } from "../../usage/service.ts";
import { VisualsSettingsStore } from "../../visuals/index.ts";
import { mcpHttp } from "../http.ts";
import { fakeCommands } from "../testing.ts";
import { McpTokens } from "../tokens.ts";

import { CURSOR } from "../../harness/acp/harnesses.ts";
import { WorktreeTrackerLive } from "../../git/WorktreeTracker.ts";

export const parent = SessionId.make("parent-session");

export const sol = "gpt-6.2-sol";

export const neon = "gemini-4-neon";

export const task = { model: neon, prompt: "Trace the build" };

export const started = Schema.decodeUnknownSync(
  Schema.Struct({
    started: Schema.NonEmptyArray(Schema.Struct({ name: Schema.String, sessionId: SessionId })),
  })
);

export const text = (result: Awaited<ReturnType<Client["callTool"]>>) =>
  JSON.stringify(result.content);

const textBlock = Schema.decodeUnknownSync(
  Schema.NonEmptyArray(Schema.Struct({ text: Schema.String }))
);

export const recordForegroundResult = (
  parentHarness: FakeHarnessSession,
  result: Awaited<ReturnType<Client["callTool"]>>,
  status: "completed" | "failed" = "completed"
) => {
  const turn = parentHarness.turns.at(-1);

  if (turn === undefined) throw new Error("missing parent Turn");

  // Claude Code replaces text content with serialized structured content when present.
  const output =
    result.structuredContent === undefined
      ? textBlock(result.content)[0].text
      : JSON.stringify(result.structuredContent);

  parentHarness.emit(
    HarnessEvent.ItemCompleted({
      turnId: turn.turnId,
      item: TurnItem.cases.ToolCall.make({
        id: "foreground-result",
        name: "mcp__polaris__subagent",
        input: { background: false },
        output,
        status,
      }),
    })
  );

  return output;
};

export const waitForForegroundReceipt = (store: EventStore["Service"], sessionId: SessionId) =>
  store.subagentReports.pending(sessionId).pipe(
    Effect.repeat({
      until: (reports) => reports.length === 0,
      schedule: Schedule.spaced("10 millis"),
    }),
    Effect.timeout("10 seconds")
  );

export const recordParentItem = Effect.fnUntraced(function* <A, E, R>(
  store: EventStore["Service"],
  harness: FakeHarnessSession,
  id: string,
  emit: Effect.Effect<A, E, R>
) {
  const turnId = harness.turns.at(-1)!.turnId;
  const stream = yield* store.subscribe({ sessionId: harness.options.sessionId });
  const result = yield* emit;
  yield* stream.pipe(
    Stream.filter(
      (item) =>
        Predicate.isTagged(item, "Event") &&
        DomainEvent.guards.TurnItemCompleted(item.envelope.event) &&
        item.envelope.event.turnId === turnId &&
        item.envelope.event.item.id === id
    ),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption)
  );

  return result;
}, Effect.scoped);

export const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ command, commandId: cid(), deviceLabel: "test" })
  );

const driver = (
  kind: "fx" | "antigravity" | "codex" | "cursor" | "copilot",
  model: string,
  name: string,
  refusedModes: Partial<Record<PermissionMode, string>> = {},
  shared = false
) => {
  let delivery = Deferred.makeUnsafe<void>();

  const defaults = {
    onTurn: () => {
      const arrived = delivery;
      delivery = Deferred.makeUnsafe<void>();
      Deferred.doneUnsafe(arrived, Effect.void);

      return [];
    },
    refusedModes,
    constellations: true,
    onInterrupt: (session: FakeHarnessSession) => {
      const last = session.turns.at(-1);

      return last === undefined
        ? []
        : [HarnessEvent.TurnEnded({ turnId: last.turnId, status: "interrupted", error: null })];
    },
  };

  const fake = makeFakeDriver(kind, shared ? { ...defaults, sharedServer: () => true } : defaults);

  return {
    ...fake,
    awaitTurn: (matches: () => boolean) =>
      Effect.gen(function* () {
        while (!matches()) yield* Deferred.await(delivery);
      }),
    driver: {
      ...fake.driver,
      listModels: Effect.succeed([
        new Model({
          id: model,
          name,
          description: null,
          isDefault: true,
          efforts: ["medium", "high"],
          defaultEffort: null,
        }),
      ]),
    },
  };
};

const scopedClient = (open: (client: Client) => Promise<void>) =>
  Effect.gen(function* () {
    const client = yield* Effect.acquireRelease(
      Effect.sync(() => new Client({ name: "subagent-test", version: "1" })),
      (client) => Effect.promise(() => client.close())
    );

    yield* Effect.promise(() => open(client));

    return client;
  });

export const connect = (url: string) =>
  scopedClient((client) =>
    // SAFETY: SDK Transport differs from StreamableHTTPClientTransport only in optional sessionId.
    client.connect(new StreamableHTTPClientTransport(new URL(url)) as Transport)
  );

const connectInMemory = (attachments: Parameters<typeof claudeConstellationOptions>[0]) =>
  Effect.gen(function* () {
    const server = claudeConstellationOptions(attachments).mcpServers?.polaris;

    if (server === undefined || server.type !== "sdk")
      return yield* Effect.die("Missing SDK server");
    yield* Effect.addFinalizer(() => Effect.promise(() => server.instance.close()));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    yield* Effect.promise(() => server.instance.connect(serverTransport));

    return yield* scopedClient((client) => client.connect(clientTransport));
  });

export const call = (client: Client, args: typeof Schema.JsonObject.Type, name = "subagent") =>
  Effect.promise(() => client.callTool({ name, arguments: args }));

export const setup = (
  options: {
    readonly mode?: PermissionMode;
    readonly inMemory?: boolean;
    readonly antigravity?: HarnessStatus;
    readonly antigravityInterim?: HarnessStatus;
    readonly sharedAntigravity?: boolean;
    readonly antigravityRefusedModes?: Partial<Record<PermissionMode, string>>;
    readonly worktree?: boolean;
    readonly repo?: string;
    readonly limits?: ReadonlyArray<PlanLimit>;
    readonly preferences?: typeof Schema.JsonObject.Type;
  } = {}
) => {
  const fx = driver("fx", sol, "GPT 6.2 Sol");

  const antigravity = driver(
    "antigravity",
    neon,
    "Gemini 4 Neon",
    options.antigravityRefusedModes,
    options.sharedAntigravity
  );

  const codex = driver("codex", sol, "GPT 6.2 Sol");
  const cursor = driver("cursor", "cursor-model", "Cursor model", CURSOR.refusedModes);
  const copilot = driver("copilot", sol, "GPT 6.2 Sol");
  const drivers = [fx, antigravity, codex, cursor, copilot];
  const availabilityReads: boolean[] = [];

  const harnessStatus = (kind: (typeof drivers)[number]["driver"]["kind"], full: boolean) => {
    if (kind === "copilot") return "unknown";

    if (kind !== "antigravity") return "ready";

    const final = options.antigravity ?? "ready";

    return full ? final : (options.antigravityInterim ?? final);
  };

  const root = tempDir();
  const settingsPath = join(root, "host-settings.json");

  if (options.preferences !== undefined)
    hostSettings(settingsPath).set(SUBAGENT_HARNESSES_KEY, options.preferences);

  const engineOptions = {
    filename: join(root, "state.sqlite"),
    interruptGrace: options.sharedAntigravity ? 60 : DEFAULT_INTERRUPT_GRACE,
    fakes: makeFakes(),
    drivers,
  };

  const engine = engineLayer(
    options.repo === undefined
      ? engineOptions
      : { ...engineOptions, worktrees: WorktreeTrackerLive }
  ).pipe(Layer.provideMerge(ConstellationHarness.layer));

  const composition = attachmentProvider.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        engine,
        Layer.succeed(ConstellationOwner)(HOST),
        Layer.succeed(SubagentSettingsPath)(() => settingsPath),
        TransferStorage.layer(join(root, "transfers.sqlite")),
        McpTokens.layer(join(root, "mcp.sqlite")),
        VisualsSettingsStore.file(join(root, "visuals-settings.json")),
        HarnessModelLists.layer.pipe(
          Layer.provideMerge(
            Layer.succeed(HarnessRegistry)({
              all: Effect.succeed(drivers.map((fake) => fake.driver)),
              get: (kind) => {
                const found = drivers.find((d) => d.driver.kind === kind);

                return found === undefined
                  ? Effect.fail(new ServiceError({ service: "harness", message: "missing driver" }))
                  : Effect.succeed(found.driver);
              },
            })
          )
        ),
        Layer.succeed(UsageIndex)({
          refresh: () => Effect.void,
          query: () => Effect.die("unexpected Usage query"),
          responses: () => Effect.die("unexpected Usage responses"),
          changes: () => Stream.empty,
          planLimits: Effect.succeed(options.limits ?? []),
        }),
        Layer.succeed(Availability)({
          get: (refresh) =>
            Effect.sync(() => {
              availabilityReads.push(refresh === true);

              return new HostHarnesses({
                checkedAt: new Date().toISOString(),
                harnesses: drivers.map(
                  ({ driver }) =>
                    new HarnessAvailability({
                      harness: driver.kind,
                      status: harnessStatus(driver.kind, refresh === true),
                      version: "fake",
                      minVersion: "fake",
                      detail: null,
                      signInArgv: null,
                      signInKind: null,
                      olderThanTested: null,
                    })
                ),
              });
            }),
          changes: Stream.empty,
        })
      )
    )
  );

  const start = Effect.gen(function* () {
    const { commands } = fakeCommands();

    const { origin } = yield* mcpHttp(commands, 0, undefined, () => ({
      model: null,
      effort: null,
      permissionMode: "full-access",
    }));

    yield* (yield* ConstellationHarness).install(origin, commands);
    const repo = options.repo ?? fakeRepo();
    yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
    const model = yield* (yield* EventStore).model;
    const workspace = [...model.workspaces.values()][0]!;
    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId: parent,
        workspaceId: workspace.id,
        harness: "fx",
        placement:
          options.worktree === true
            ? SessionPlacement.cases.NewWorktree.make({ branch: "parent-branch", baseRef: null })
            : SessionPlacement.cases.InPlace.make({}),
        permissionMode: options.mode ?? "supervised",
        model: sol,
        effort: null,
        prompt: "Delegate the task",
        attachments: [],
      })
    );
    yield* fx.awaitTurn(() => fx.latest(parent)?.turns.length === 1);
    const attachments = fx.latest(parent)?.options.constellations;
    const endpoint = attachments?.[0]?.url;

    if (attachments === undefined || endpoint === undefined)
      return yield* Effect.die("Parent did not receive the Polaris MCP");

    const client = yield* options.inMemory === true
      ? connectInMemory(attachments)
      : connect(endpoint);

    return {
      origin,
      client,
      workspace,
      fx,
      antigravity,
      codex,
      cursor,
      copilot,
      availabilityReads,
    };
  });

  return { composition, start };
};
