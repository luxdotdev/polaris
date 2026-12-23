import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { DomainEvent, type SettingValue } from "@polaris/protocol";
import { Deferred, Effect, Layer, Stream } from "effect";
import { ClientSettings } from "../../clientSettings/index.ts";
import { session } from "../../constellation/delivery/testing.ts";
import { DataQueries, DataSources } from "../../data/index.ts";
import { EventStore } from "../../store/EventStore.ts";
import { TraceRuntime, TraceSessions, TraceStore } from "../../traces/index.ts";
import { mcpHttp } from "../http.ts";
import { McpTokens } from "../tokens.ts";
import { WORKER_TOOL_NAMES, fakeCommands, workerBinding } from "../testing.ts";
import { source } from "./data.testing.ts";

/** The Desktop App's `views` Client Setting (Settings → Views), as it publishes it. */
const views = (visible: ReadonlyArray<string>): SettingValue => ({
  key: "views",
  description: "Top-level views in this Client's title bar.",
  type: { type: "object" },
  default: { preset: "full-stack", visible: [] },
  value: { preset: "minimal", visible },
  overridden: true,
  userOnly: false,
});

const snapshot = (visible: ReadonlyArray<string>) => ({
  settings: [views(visible)],
  sessionId: workerBinding.sessionId,
  active: true,
});

const text = (result: Awaited<ReturnType<Client["callTool"]>>) => JSON.stringify(result.content);

const unexpectedDataCall = () => Effect.die("Unexpected Data operation in Views fixture");

const dataLayers = Layer.mergeAll(
  Layer.succeed(DataSources, {
    list: () => Effect.succeed([source]),
    refresh: unexpectedDataCall,
    resolve: unexpectedDataCall,
    watch: () => Stream.fromEffect(unexpectedDataCall()),
    save: unexpectedDataCall,
    remove: unexpectedDataCall,
    label: unexpectedDataCall,
    access: unexpectedDataCall,
  }),
  Layer.succeed(DataQueries, {
    execute: unexpectedDataCall,
    commitEdits: unexpectedDataCall,
    describe: unexpectedDataCall,
    query: unexpectedDataCall,
    queryStream: () => Stream.fromEffect(unexpectedDataCall()),
    watchLog: () => Stream.fromEffect(unexpectedDataCall()),
    pageLog: unexpectedDataCall,
    awaitApproval: unexpectedDataCall,
    recordOutside: unexpectedDataCall,
  })
);

const traceLayers = (root: string) =>
  TraceRuntime.layerAt(null).pipe(
    Layer.provideMerge(TraceStore.layerAt(join(root, "traces.sqlite"))),
    Layer.provideMerge(TraceSessions.layer),
    Layer.provideMerge(EventStore.layerSqlite(":memory:"))
  );

test("hiding views in a Client never takes their tools from agents, over the Daemon's MCP", async () => {
  const root = newTempDir("pl-views-", { short: true });

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* EventStore;
          yield* store.commit({
            commandId: null,
            decide: () =>
              Effect.succeed([
                DomainEvent.cases.SessionCreated.make({
                  session: session(workerBinding.sessionId),
                }),
              ]),
          });

          // A Desktop App showing this session, with Minimal: Data, Traces and Requests hidden.
          const relay = yield* ClientSettings;
          const ready = yield* Deferred.make<void>();
          yield* Effect.forkScoped(
            relay
              .connect(1, snapshot(["orchestrate", "edit"]))
              .pipe(
                Stream.runForEach((request) =>
                  request === null ? Deferred.succeed(ready, undefined) : Effect.void
                )
              )
          );
          yield* Deferred.await(ready);

          // The production wiring: one catalog served by the Daemon's MCP HTTP endpoint.
          const { origin } = yield* mcpHttp(fakeCommands().commands);
          const token = yield* (yield* McpTokens).issue(workerBinding);
          const client = new Client({ name: "views-test", version: "1" });

          const publish = (visible: ReadonlyArray<string>) =>
            Effect.runPromise(relay.publish(1, snapshot(visible)));

          yield* Effect.promise(async () => {
            try {
              // SAFETY: the SDK's optional sessionId differs only under exactOptionalPropertyTypes.
              await client.connect(
                new StreamableHTTPClientTransport(new URL(`${origin}/mcp/${token}`)) as Transport
              );
              const names = async () => (await client.listTools()).tools.map((tool) => tool.name);

              // The catalog's own session tools reach the connected Client and read its views.
              const read = await client.callTool({
                name: "settings",
                arguments: { verb: "get", key: "views", scope: "client" },
              });

              expect(read.isError).not.toBe(true);
              expect(text(read)).toContain("minimal");
              expect(text(read)).not.toContain("traces");

              const readSources = async () => {
                const result = await client.callTool({ name: "data_sources", arguments: {} });
                expect(result.isError).not.toBe(true);
                expect(result.structuredContent).toMatchObject({ sources: [{ name: "app" }] });
              };

              const minimal = await names();

              const required = [...WORKER_TOOL_NAMES, "data_sources", "traces"];
              expect(required.filter((name) => !minimal.includes(name))).toEqual([]);
              await readSources();

              await publish(["orchestrate", "review", "edit", "data", "traces", "requests"]);
              expect(
                text(
                  await client.callTool({
                    name: "settings",
                    arguments: { verb: "get", key: "views", scope: "client" },
                  })
                )
              ).toContain("requests");
              expect(await names()).toEqual(minimal);
              await readSources();

              await publish(["orchestrate"]);
              expect(await names()).toEqual(minimal);
            } finally {
              await client.close();
            }
          });
        })
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            traceLayers(root),
            McpTokens.layer(join(root, "tokens.sqlite")),
            ClientSettings.layer,
            dataLayers
          )
        )
      )
    );
  } finally {
    removeTempDir(root);
  }
});
