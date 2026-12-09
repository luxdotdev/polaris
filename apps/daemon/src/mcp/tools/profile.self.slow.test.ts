import { expect, test } from "bun:test";
import { mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { Effect, Fiber, Layer, Schema, Stream } from "effect";
import {
  AgentSession,
  DomainEvent,
  Profile,
  SessionId,
  Workspace,
  WorkspaceId,
} from "@polaris/protocol";
import { newTempDir, removeTempDirSettled } from "../../platform/tempDir.testing.ts";
import { session, send } from "../../constellation/delivery/testing.ts";
import { sweepingEvents } from "../../constellation/sweeps/testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ApprovalPolicy } from "../../services.ts";
import { TraceRuntime, TraceSessions, TraceStore } from "../../traces/index.ts";
import { LATE_ATTACH_LIMIT, Profiles } from "../../traces/profiles/index.ts";
import { withProfiles } from "../../traces/profiles/testing.ts";
import { DAEMON_SERVICE } from "../../traces/self/tracer.ts";
import { developerMode, makeTestDeveloperMode } from "../../traces/self/testing.ts";
import { TEST_SESSION } from "../../traces/testing.ts";
import { attachConstellation } from "../../harness/constellation/attachment.ts";
import { McpTokens } from "../tokens.ts";
import { mcpHttp } from "../http.ts";
import { fakeCommands } from "../testing.ts";
import { plainBinding } from "./data.testing.ts";

const ToolResult = Schema.Struct({
  isError: Schema.optionalKey(Schema.Boolean),
  content: Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.String })),
  structuredContent: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
});

const decodeResult = Schema.decodeUnknownSync(ToolResult);

const CpuProfileFile = Schema.fromJsonString(
  Schema.Struct({
    startTime: Schema.Number,
    endTime: Schema.Number,
    nodes: Schema.Array(Schema.Unknown),
    samples: Schema.Array(Schema.Number),
    timeDeltas: Schema.Array(Schema.Number),
  })
);

const spinBriefly = () => {
  const until = performance.now() + 40;
  let total = 0;

  while (performance.now() < until) for (let i = 0; i < 5000; i++) total += Math.sqrt(i);

  return total;
};

const waitForRecording = (profiles: Profiles["Service"], id: SessionId) =>
  profiles.watch(id).pipe(
    Stream.filter((s) => s.profiles.some((p) => p.status === "recording")),
    Stream.runHead,
    Effect.timeout("5 seconds")
  );

const connectHttp = async (url: string) => {
  const client = new Client({ name: "profile-self-test", version: "1" });
  // SAFETY: the SDK transport contract differs only by sessionId's undefined under exactOptionalPropertyTypes.
  const connection = new StreamableHTTPClientTransport(new URL(url)) as Transport;
  await client.connect(connection);

  return client;
};

test("profile { self: true } over MCP HTTP enforces Developer Mode, Polaris Workspace, paired Sweeps, single-flight and records this process (ENG-1394)", async () => {
  const root = newTempDir("self-prof-http-", { short: true });
  const cwd = join(root, "package");
  await mkdir(cwd);

  const workspace = new Workspace({
    id: plainBinding.workspaceId,
    path: root,
    name: "Polaris fixture",
    isGitRepo: false,
    worktreeRoot: `${root}.worktrees`,
    hidden: false,
    registeredAt: new Date().toISOString(),
  });

  const policyLayer = Layer.succeed(ApprovalPolicy)({
    readOnly: () => false,
    decide: () => Effect.succeed(null),
  });

  const events = EventStore.layerSqlite(join(root, "events.sqlite"));
  const traceSessions = TraceSessions.layer.pipe(Layer.provideMerge(events));
  const traceStore = TraceStore.layerAt(join(root, "traces.sqlite"));

  const traceRuntime = TraceRuntime.layerAt(join(root, "trace-tokens.json")).pipe(
    Layer.provide(policyLayer),
    Layer.provideMerge(traceStore),
    Layer.provideMerge(traceSessions)
  );

  const profilesLayer = Profiles.layerAt(join(root, "profiles")).pipe(
    Layer.provideMerge(traceRuntime),
    Layer.provide(policyLayer),
    Layer.provideMerge(McpTokens.layer(join(root, "mcp.sqlite")))
  );

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const mode = yield* makeTestDeveloperMode();
          yield* Effect.gen(function* () {
            const store = yield* EventStore;
            const profiles = yield* Profiles;
            const commands = fakeCommands().commands;
            const { origin } = yield* mcpHttp(commands);

            yield* store.commit({
              commandId: null,
              decide: () =>
                Effect.succeed([
                  DomainEvent.cases.WorkspaceRegistered.make({ workspace }),
                  DomainEvent.cases.SessionCreated.make({
                    session: Schema.decodeUnknownSync(AgentSession)({
                      ...Schema.encodeSync(AgentSession)(session(plainBinding.sessionId)),
                      workspaceId: workspace.id,
                      cwd,
                    }),
                  }),
                ]),
            });
            yield* send(plainBinding.sessionId, "Profile this daemon");

            const attachment = yield* attachConstellation(plainBinding, origin, commands);

            yield* Effect.promise(async () => {
              const client = await connectHttp(attachment.url);

              const callProfile = async (args: Record<string, typeof Schema.Json.Type>) =>
                decodeResult(await client.callTool({ name: "profile", arguments: args }));

              try {
                const listed = (await client.listTools()).tools.find((t) => t.name === "profile");
                expect(listed?.description).toContain(
                  "or, with Developer Mode on in the Polaris Workspace, profile this Daemon itself"
                );

                // 1. Developer Mode off -> E-DEVELOPER-MODE with Fix.
                const whenOff = await callProfile({ self: true, seconds: 1 });
                expect(whenOff.isError).toBe(true);
                expect(whenOff.structuredContent?.code).toBe("E-DEVELOPER-MODE");
                expect(whenOff.content[0]!.text).toContain("E-DEVELOPER-MODE");
                expect(whenOff.content[0]!.text).toContain("Fix:");

                // 2. Developer Mode on, but caller is outside the Polaris Workspace -> E-DEVELOPER-MODE.
                await Effect.runPromise(
                  mode.set(
                    developerMode({
                      stored: true,
                      polarisWorkspaceId: WorkspaceId.make("ws_other"),
                    })
                  )
                );
                const wrongWorkspace = await callProfile({ self: true, seconds: 1 });
                expect(wrongWorkspace.isError).toBe(true);
                expect(wrongWorkspace.structuredContent?.code).toBe("E-DEVELOPER-MODE");
                expect(wrongWorkspace.content[0]!.text).toContain("Fix:");

                // 3. Developer Mode on in Polaris Workspace -> succeeds, and a concurrent call is E-PROFILE-BUSY.
                await Effect.runPromise(
                  mode.set(developerMode({ stored: true, polarisWorkspaceId: workspace.id }))
                );

                const recordingStarted = Effect.runPromise(
                  waitForRecording(profiles, plainBinding.sessionId)
                );

                const firstPromise = callProfile({ self: true, seconds: 1 });
                const workTimer = setInterval(spinBriefly, 150);

                let busy: ReturnType<typeof decodeResult>;
                let first: ReturnType<typeof decodeResult>;

                try {
                  await recordingStarted;
                  busy = await callProfile({ self: true, seconds: 1 });
                  first = await firstPromise;
                } finally {
                  clearInterval(workTimer);
                }

                expect(busy.isError).toBe(true);
                expect(busy.structuredContent?.code).toBe("E-PROFILE-BUSY");
                expect(busy.structuredContent?.fix).toBe(
                  "Wait for the current self-profile to finish, then retry."
                );
                expect(busy.content[0]!.text).toContain("Fix:");

                expect(first.isError).not.toBe(true);

                const recorded = Schema.decodeUnknownSync(Profile)(
                  first.structuredContent?.profile
                );

                expect(recorded.status).toBe("completed");
                expect(recorded.runtime).toBe("bun");
                expect(recorded.origin).toBe("attach");
                expect(recorded.pid).toBe(process.pid);
                expect(recorded.command).toBe("polaris daemon");
                expect(recorded.service).toBe(DAEMON_SERVICE);
                expect(recorded.path).toEndWith("self.cpuprofile");
                expect(first.content[0]!.text).toContain("Hot functions · self time");
                expect(first.content[0]!.text).toContain("Hot functions · total time");
                expect(first.content[0]!.text).toContain("Hot path");
                expect(first.content[0]!.text).not.toContain(LATE_ATTACH_LIMIT);

                if (process.platform !== "win32")
                  expect((await stat(recorded.path!)).mode & 0o777).toBe(0o600);

                const raw = Schema.decodeUnknownSync(CpuProfileFile)(
                  await readFile(recorded.path!, "utf8")
                );

                expect(raw.nodes.length).toBeGreaterThan(0);
                expect(raw.samples.length).toBeGreaterThan(0);
                expect(first.content[0]!.text).toContain("spinBriefly");

                // Reading the stored self-profile back by id works and omits the V8 caveat.
                const reread = await callProfile({ id: recorded.id });
                expect(reread.isError).not.toBe(true);
                expect(reread.content[0]!.text).toContain(`profile ${recorded.id}`);
                expect(reread.content[0]!.text).not.toContain(LATE_ATTACH_LIMIT);

                // 4. Paired Sweeps holding Polaris's own traces -> E-SWEEP-INDEPENDENT.
                await Effect.runPromise(
                  store.commit({
                    commandId: null,
                    decide: () =>
                      Effect.succeed([
                        ...sweepingEvents(plainBinding.sessionId, SessionId.make("pair-other")),
                      ]),
                  })
                );
                const held = await callProfile({ self: true, seconds: 1 });
                expect(held.isError).toBe(true);
                expect(held.structuredContent?.code).toBe("E-SWEEP-INDEPENDENT");
                expect(held.content[0]!.text).toContain("Polaris's own traces");
                expect(held.content[0]!.text).toContain("Fix:");
              } finally {
                await client.close();
              }
            });
          }).pipe(Effect.provide(mode.layer));
        }).pipe(Effect.provide(profilesLayer))
      )
    );
  } finally {
    await removeTempDirSettled(root);
  }
}, 30_000);

test(
  "interrupting a Daemon self-profile stops the inspector, discards the partial recording and releases single-flight (ENG-1394)",
  () =>
    withProfiles(async ({ runtime }) => {
      const profiles = await runtime.runPromise(Profiles);

      // Invalid durations fail before taking the single-flight slot.
      for (const bad of [0, 31, 1.5]) {
        const error = await runtime.runPromise(profiles.self(TEST_SESSION, bad).pipe(Effect.flip));
        expect(error.code).toBe("E-PROFILE-INVALID");
      }

      await runtime.runPromise(
        Effect.gen(function* () {
          const recordingStarted = yield* Effect.forkChild(
            waitForRecording(profiles, TEST_SESSION)
          );

          const fiber = yield* Effect.forkChild(profiles.self(TEST_SESSION, 10));
          yield* Fiber.join(recordingStarted);

          // While running, a concurrent call is refused with E-PROFILE-BUSY.
          const busy = yield* profiles.self(TEST_SESSION, 1).pipe(Effect.flip);
          expect(busy.code).toBe("E-PROFILE-BUSY");

          yield* Fiber.interrupt(fiber);
        })
      );

      // No recording remains on disk and a fresh self-profile succeeds cleanly.
      expect(await runtime.runPromise(profiles.list(TEST_SESSION))).toEqual([]);

      const next = await runtime.runPromise(profiles.self(TEST_SESSION, 1));
      expect(next.status).toBe("completed");
      expect(next.runtime).toBe("bun");
      expect(next.service).toBe(DAEMON_SERVICE);
    }),
  30_000
);
