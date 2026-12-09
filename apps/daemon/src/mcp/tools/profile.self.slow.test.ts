import { expect, test } from "bun:test";
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { Session, type Profiler } from "node:inspector";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { Deferred, Effect, Fiber, Layer, Schema, Stream } from "effect";
import { RpcTest } from "effect/rpc";
import {
  AgentSession,
  DomainEvent,
  Profile,
  ProfileError,
  ProfilesRpcs,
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
import { profileJob } from "../../traces/profiles/workerClient.ts";
import type { InspectorSession } from "../../traces/profiles/self.ts";
import { ProfilesRpcsLive } from "../../traces/profiles/rpcs.ts";
import { cpuWork, withProfiles } from "../../traces/profiles/testing.ts";
import { DAEMON_SERVICE } from "../../traces/self/tracer.ts";
import { developerMode, makeTestDeveloperMode } from "../../traces/self/testing.ts";
import { TEST_SESSION } from "../../traces/testing.ts";
import { attachConstellation } from "../../harness/constellation/attachment.ts";
import { DeveloperModeState } from "../../developerMode/service.ts";
import type { HeldRefusal } from "../../constellation/sweeps/index.ts";
import { McpBinding } from "../binding.ts";
import { McpTokens } from "../tokens.ts";
import { mcpHttp } from "../http.ts";
import { unavailableSessions } from "../sessions/index.ts";
import { sessionProfileTools } from "../sessions/profiles.ts";
import { fakeCommands } from "../testing.ts";
import { plainBinding } from "./data.testing.ts";
import { profileTool } from "./profile.ts";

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

const SelfInputSchema = Schema.Struct({
  properties: Schema.Struct({
    self: Schema.Struct({ description: Schema.String }),
  }),
});

type PostCallback = (error: Error | null, params?: Profiler.StopReturnType) => void;

const spyInspector = () => {
  const posts: string[] = [];
  let disconnects = 0;
  let resolveStart!: () => void;

  const startResolved = new Promise<void>((resolve) => {
    resolveStart = resolve;
  });

  // oxlint-disable-next-line typescript/unbound-method -- Save prototype method to forward and restore with receiver `this`.
  const origPost = Session.prototype.post;

  // SAFETY: Calling the saved overloaded post method via its generic `(method, callback?)` overload.
  const invokeOrigPost = origPost as (
    this: Session,
    method: string,
    callback?: PostCallback
  ) => void;

  // oxlint-disable-next-line typescript/unbound-method -- Save prototype method to forward and restore with receiver `this`.
  const origDisconnect = Session.prototype.disconnect;

  const wrapCallback =
    (method: string, cb: PostCallback): PostCallback =>
    (error, params) => {
      if (method === "Profiler.start" && error === null) resolveStart();
      cb(error, params);
    };

  const wrappedPost = function (this: Session, method: string, callback?: PostCallback): void {
    posts.push(method);

    if (callback !== undefined) {
      invokeOrigPost.call(this, method, wrapCallback(method, callback));

      return;
    }

    invokeOrigPost.call(this, method);
  };

  // SAFETY: wrappedPost forwards every Session.prototype.post overload verbatim to origPost.
  Session.prototype.post = wrappedPost as typeof Session.prototype.post;

  Session.prototype.disconnect = function (this: Session) {
    disconnects += 1;

    return origDisconnect.call(this);
  };

  return {
    posts,
    disconnects: () => disconnects,
    startResolved,
    restore: () => {
      Session.prototype.post = origPost;
      Session.prototype.disconnect = origDisconnect;
    },
  };
};

const makeProfilesRpc = () => RpcTest.makeClient(ProfilesRpcs);

type ProfilesRpcClient = Effect.Success<ReturnType<typeof makeProfilesRpc>>;

interface HttpFixture {
  readonly root: string;
  readonly workspace: Workspace;
  readonly secondSession: SessionId;
  readonly mode: Effect.Success<ReturnType<typeof makeTestDeveloperMode>>;
  readonly store: EventStore["Service"];
  readonly profiles: Profiles["Service"];
  readonly rpc: ProfilesRpcClient;
  readonly callPrimary: (
    args: Record<string, typeof Schema.Json.Type>
  ) => Promise<ReturnType<typeof decodeResult>>;
  readonly callSecondary: (
    args: Record<string, typeof Schema.Json.Type>
  ) => Promise<ReturnType<typeof decodeResult>>;
  readonly listTools: () => ReturnType<Client["listTools"]>;
}

const withMcpHttpFixture = async (run: (fixture: HttpFixture) => Promise<void>) => {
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

  const secondSession = SessionId.make("second-session");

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

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const mode = yield* makeTestDeveloperMode();

          const profilesLayer = Profiles.layerAt(join(root, "profiles")).pipe(
            Layer.provideMerge(traceRuntime),
            Layer.provideMerge(mode.layer),
            Layer.provide(policyLayer),
            Layer.provideMerge(McpTokens.layer(join(root, "mcp.sqlite")))
          );

          yield* Effect.gen(function* () {
            const store = yield* EventStore;
            const profiles = yield* Profiles;
            const commands = fakeCommands().commands;
            const { origin } = yield* mcpHttp(commands);

            const rpc = yield* makeProfilesRpc().pipe(
              Effect.provide(
                ProfilesRpcsLive.pipe(Layer.provide(Layer.succeed(Profiles, profiles)))
              )
            );

            const makeSession = (id: SessionId) =>
              Schema.decodeUnknownSync(AgentSession)({
                ...Schema.encodeSync(AgentSession)(session(id)),
                workspaceId: workspace.id,
                cwd,
              });

            yield* store.commit({
              commandId: null,
              decide: () =>
                Effect.succeed([
                  DomainEvent.cases.WorkspaceRegistered.make({ workspace }),
                  DomainEvent.cases.SessionCreated.make({
                    session: makeSession(plainBinding.sessionId),
                  }),
                  DomainEvent.cases.SessionCreated.make({ session: makeSession(secondSession) }),
                ]),
            });
            yield* send(plainBinding.sessionId, "Profile this daemon");
            yield* send(secondSession, "Second session in checkout");

            const primaryAttachment = yield* attachConstellation(plainBinding, origin, commands);

            const secondaryAttachment = yield* attachConstellation(
              McpBinding.cases.Plain.make({
                ...plainBinding,
                sessionId: secondSession,
              }),
              origin,
              commands
            );

            yield* Effect.promise(async () => {
              const primary = await connectHttp(primaryAttachment.url);
              const secondary = await connectHttp(secondaryAttachment.url);

              try {
                await run({
                  root,
                  workspace,
                  secondSession,
                  mode,
                  store,
                  profiles,
                  rpc,
                  callPrimary: async (args) =>
                    decodeResult(await primary.callTool({ name: "profile", arguments: args })),
                  callSecondary: async (args) =>
                    decodeResult(await secondary.callTool({ name: "profile", arguments: args })),
                  listTools: () => primary.listTools(),
                });
              } finally {
                await secondary.close();
                await primary.close();
              }
            });
          }).pipe(Effect.provide(profilesLayer));
        })
      )
    );
  } finally {
    await removeTempDirSettled(root);
  }
};

const readWatchIds = (
  rpc: HttpFixture["rpc"],
  sessionId: SessionId,
  predicate: (ids: ReadonlyArray<string>) => boolean
) =>
  rpc["profiles.watch"]({ sessionId }).pipe(
    Stream.map((snapshot) => snapshot.profiles.map((p) => p.id)),
    Stream.filter(predicate),
    Stream.runHead,
    Effect.timeout("5 seconds")
  );

test(
  "profile { self: true } and every read path enforce Developer Mode, Polaris Workspace, paired Sweeps and single-flight (ENG-1394, V-118, V-120)",
  () =>
    withMcpHttpFixture(async (f) => {
      const listed = (await f.listTools()).tools.find((t) => t.name === "profile");
      expect(listed?.description).toContain(
        "or, with Developer Mode on in the Polaris Workspace, profile this Daemon itself"
      );

      const schema = Schema.decodeUnknownSync(SelfInputSchema)(listed?.inputSchema);
      expect(schema.properties.self.description).toBe("Profile this running Daemon in-process.");

      // 1. Developer Mode off -> E-DEVELOPER-MODE with Fix.
      const whenOff = await f.callPrimary({ self: true, seconds: 1 });
      expect(whenOff.isError).toBe(true);
      expect(whenOff.structuredContent?.code).toBe("E-DEVELOPER-MODE");
      expect(whenOff.content[0]!.text).toContain("Fix:");

      // 2. Developer Mode on, outside Polaris Workspace -> E-DEVELOPER-MODE.
      await Effect.runPromise(
        f.mode.set(
          developerMode({ stored: true, polarisWorkspaceId: WorkspaceId.make("ws_other") })
        )
      );
      const wrongWorkspace = await f.callPrimary({ self: true, seconds: 1 });
      expect(wrongWorkspace.isError).toBe(true);
      expect(wrongWorkspace.structuredContent?.code).toBe("E-DEVELOPER-MODE");

      // 3. Developer Mode on in Polaris Workspace -> succeeds, concurrent call is E-PROFILE-BUSY.
      await Effect.runPromise(
        f.mode.set(developerMode({ stored: true, polarisWorkspaceId: f.workspace.id }))
      );

      const recordingStarted = Effect.runPromise(
        waitForRecording(f.profiles, plainBinding.sessionId)
      );

      const firstPromise = f.callPrimary({ self: true, seconds: 1 });
      const workTimer = setInterval(spinBriefly, 150);

      let busy: ReturnType<typeof decodeResult>;
      let first: ReturnType<typeof decodeResult>;

      try {
        await recordingStarted;
        busy = await f.callPrimary({ self: true, seconds: 1 });
        first = await firstPromise;
      } finally {
        clearInterval(workTimer);
      }

      expect(busy.isError).toBe(true);
      expect(busy.structuredContent?.code).toBe("E-PROFILE-BUSY");
      expect(busy.structuredContent?.fix).toBe(
        "Wait for the current self-profile to finish, then retry."
      );
      expect(first.isError).not.toBe(true);

      const recorded = Schema.decodeUnknownSync(Profile)(first.structuredContent?.profile);
      expect(recorded.status).toBe("completed");
      expect(recorded.runtime).toBe("bun");
      expect(recorded.origin).toBe("attach");
      expect(recorded.pid).toBe(process.pid);
      expect(recorded.command).toBe("polaris daemon");
      expect(recorded.service).toBe(DAEMON_SERVICE);
      expect(recorded.path).toEndWith("self.cpuprofile");
      expect(first.content[0]!.text).toContain("Hot functions · self time");
      expect(first.content[0]!.text).toContain("spinBriefly");
      expect(first.content[0]!.text).not.toContain(LATE_ATTACH_LIMIT);

      if (process.platform !== "win32")
        expect((await stat(recorded.path!)).mode & 0o777).toBe(0o600);

      const raw = Schema.decodeUnknownSync(CpuProfileFile)(await readFile(recorded.path!, "utf8"));
      expect(raw.nodes.length).toBeGreaterThan(0);
      expect(raw.samples.length).toBeGreaterThan(0);

      // Record an ordinary command profile beside it to prove normal profiles stay readable.
      const normalResult = await f.callPrimary({ command: ["bun", "-e", cpuWork] });
      expect(normalResult.isError).not.toBe(true);
      const ordinary = Schema.decodeUnknownSync(Profile)(normalResult.structuredContent?.profile);

      // 4. Read-time gate ON: list, watch, RPC get, MCP id reads all succeed.
      expect(
        (await Effect.runPromise(f.profiles.list(plainBinding.sessionId))).map((p) => p.id)
      ).toContain(recorded.id);

      const rpcDetail = await Effect.runPromise(
        f.rpc["profiles.get"]({ sessionId: plainBinding.sessionId, profileId: recorded.id })
      );

      expect(rpcDetail.profile.id).toBe(recorded.id);
      const reread = await f.callPrimary({ id: recorded.id });
      expect(reread.isError).not.toBe(true);
      expect(reread.content[0]!.text).not.toContain(LATE_ATTACH_LIMIT);

      // 5. V-118/V-120: an open RPC watch stream drops self-profiles as soon as Developer Mode turns off.
      await Effect.runPromise(
        Effect.gen(function* () {
          const sawSelf = yield* Deferred.make<void>();
          const dropped = yield* Deferred.make<ReadonlyArray<string>>();

          const watcher = yield* Effect.forkChild(
            f.rpc["profiles.watch"]({ sessionId: plainBinding.sessionId }).pipe(
              Stream.map((snapshot) => snapshot.profiles.map((p) => p.id)),
              Stream.runForEach((ids) =>
                Effect.gen(function* () {
                  if (ids.includes(recorded.id)) yield* Deferred.succeed(sawSelf, undefined);
                  else if (yield* Deferred.isDone(sawSelf)) yield* Deferred.succeed(dropped, ids);
                })
              )
            )
          );

          try {
            yield* Deferred.await(sawSelf).pipe(Effect.timeout("5 seconds"));
            yield* f.mode.set(developerMode({ stored: false, polarisWorkspaceId: f.workspace.id }));
            const next = yield* Deferred.await(dropped).pipe(Effect.timeout("5 seconds"));
            expect(next).toEqual([ordinary.id]);
          } finally {
            yield* Fiber.interrupt(watcher);
          }
        })
      );

      expect(
        (await Effect.runPromise(f.profiles.list(plainBinding.sessionId))).map((p) => p.id)
      ).toEqual([ordinary.id]);

      const rpcDenied = await Effect.runPromise(
        f.rpc["profiles.get"]({
          sessionId: plainBinding.sessionId,
          profileId: recorded.id,
        }).pipe(Effect.flip)
      );

      expect(Schema.is(ProfileError)(rpcDenied)).toBe(true);
      expect(Schema.is(ProfileError)(rpcDenied) && rpcDenied.code).toBe("E-PROFILE-UNAVAILABLE");

      // Ordinary profile still readable over RPC and MCP while Developer Mode is off.
      const rpcOrdinary = await Effect.runPromise(
        f.rpc["profiles.get"]({ sessionId: plainBinding.sessionId, profileId: ordinary.id })
      );

      expect(rpcOrdinary.profile.id).toBe(ordinary.id);
      expect((await f.callPrimary({ id: ordinary.id })).isError).not.toBe(true);

      // Same session and another session in the same checkout are both refused by MCP profile { id }.
      for (const read of [
        await f.callPrimary({ id: recorded.id }),
        await f.callSecondary({ id: recorded.id }),
      ]) {
        expect(read.isError).toBe(true);
        expect(read.structuredContent?.code).toBe("E-DEVELOPER-MODE");
        expect(read.content[0]!.text).toContain("Fix:");
      }

      // 6. Developer Mode ON, wrong Workspace -> MCP profile { id } refused with E-DEVELOPER-MODE.
      await Effect.runPromise(
        f.mode.set(
          developerMode({ stored: true, polarisWorkspaceId: WorkspaceId.make("ws_other") })
        )
      );
      const wrongWsRead = await f.callPrimary({ id: recorded.id });
      expect(wrongWsRead.isError).toBe(true);
      expect(wrongWsRead.structuredContent?.code).toBe("E-DEVELOPER-MODE");

      // 7. Developer Mode back ON in Polaris Workspace -> watch re-emits self-profile.
      await Effect.runPromise(
        Effect.gen(function* () {
          const watchShown = yield* Effect.forkChild(
            readWatchIds(f.rpc, plainBinding.sessionId, (ids) => ids.includes(recorded.id))
          );

          yield* f.mode.set(developerMode({ stored: true, polarisWorkspaceId: f.workspace.id }));
          yield* Fiber.join(watchShown);
        })
      );

      // 8. Paired Sweeps hold -> refuses both self capture and id read, even ahead of Developer Mode.
      await Effect.runPromise(
        f.store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              ...sweepingEvents(plainBinding.sessionId, SessionId.make("pair-other")),
            ]),
        })
      );

      for (const call of [
        await f.callPrimary({ self: true, seconds: 1 }),
        await f.callPrimary({ id: recorded.id }),
      ]) {
        expect(call.isError).toBe(true);
        expect(call.structuredContent?.code).toBe("E-SWEEP-INDEPENDENT");
        expect(call.content[0]!.text).toContain("Polaris's own traces");
        expect(call.content[0]!.text).toContain("Fix:");
      }

      expect((await f.callPrimary({ id: ordinary.id })).isError).not.toBe(true);

      // SR nit: paired-Sweep hold is checked before Developer Mode.
      await Effect.runPromise(
        f.mode.set(developerMode({ stored: false, polarisWorkspaceId: f.workspace.id }))
      );

      for (const call of [
        await f.callPrimary({ self: true, seconds: 1 }),
        await f.callPrimary({ id: recorded.id }),
      ]) {
        expect(call.isError).toBe(true);
        expect(call.structuredContent?.code).toBe("E-SWEEP-INDEPENDENT");
      }
    }),
  40_000
);

test(
  "SR-1/V-120: turning Developer Mode off mid-capture over MCP HTTP stops the profiler promptly and discards the recording",
  () =>
    withMcpHttpFixture(async (f) => {
      await Effect.runPromise(
        f.mode.set(developerMode({ stored: true, polarisWorkspaceId: f.workspace.id }))
      );

      const spy = spyInspector();

      try {
        const started = performance.now();
        const call = f.callPrimary({ self: true, seconds: 15 });
        await spy.startResolved;
        await Effect.runPromise(
          f.mode.set(developerMode({ stored: false, polarisWorkspaceId: f.workspace.id }))
        );
        const result = await call;

        expect(performance.now() - started).toBeLessThan(3_000);
        expect(result.isError).toBe(true);
        expect(result.structuredContent?.code).toBe("E-DEVELOPER-MODE");
        expect(result.content[0]!.text).toContain("Fix:");
        expect(spy.posts).toContain("Profiler.start");
        expect(spy.posts).toContain("Profiler.stop");
        expect(spy.disconnects()).toBeGreaterThanOrEqual(1);
      } finally {
        spy.restore();
      }

      // Turning Developer Mode back on confirms nothing was retained on disk.
      await Effect.runPromise(
        f.mode.set(developerMode({ stored: true, polarisWorkspaceId: f.workspace.id }))
      );
      expect(await Effect.runPromise(f.profiles.list(plainBinding.sessionId))).toEqual([]);
    }),
  30_000
);

test(
  "SR-3: interrupting after Profiler.start resolves runs Profiler.stop and disconnect, discards recording and releases single-flight (ENG-1394)",
  () =>
    withProfiles(
      async ({ runtime }) => {
        const profiles = await runtime.runPromise(Profiles);

        // Invalid durations fail before taking the single-flight slot.
        for (const bad of [0, 31, 1.5]) {
          const error = await runtime.runPromise(
            profiles.self(TEST_SESSION, bad).pipe(Effect.flip)
          );

          expect(error.code).toBe("E-PROFILE-INVALID");
        }

        const spy = spyInspector();

        try {
          await runtime.runPromise(
            Effect.gen(function* () {
              const fiber = yield* Effect.forkChild(profiles.self(TEST_SESSION, 10));
              yield* Effect.promise(() => spy.startResolved);

              // While running, a concurrent call is refused with E-PROFILE-BUSY.
              const busy = yield* profiles.self(TEST_SESSION, 1).pipe(Effect.flip);
              expect(busy.code).toBe("E-PROFILE-BUSY");

              yield* Fiber.interrupt(fiber);
            })
          );

          expect(spy.posts).toContain("Profiler.enable");
          expect(spy.posts).toContain("Profiler.start");
          expect(spy.posts).toContain("Profiler.stop");
          expect(spy.disconnects()).toBeGreaterThanOrEqual(1);
        } finally {
          spy.restore();
        }

        // No recording remains on disk and a fresh self-profile succeeds cleanly.
        expect(await runtime.runPromise(profiles.list(TEST_SESSION))).toEqual([]);

        const next = await runtime.runPromise(profiles.self(TEST_SESSION, 1));
        expect(next.status).toBe("completed");
        expect(next.runtime).toBe("bun");
        expect(next.service).toBe(DAEMON_SERVICE);
      },
      { developerMode: developerMode({ stored: true }) }
    ),
  30_000
);

test(
  "SR-3: oversized self-profile payload discards the recording from real Profiles storage and leaves nothing retained",
  () =>
    withProfiles(
      async ({ root, runtime }) => {
        const profiles = await runtime.runPromise(Profiles);

        const error = await runtime.runPromise(profiles.self(TEST_SESSION, 1).pipe(Effect.flip));
        expect(error.code).toBe("E-PROFILE-INVALID");
        expect(await runtime.runPromise(profiles.list(TEST_SESSION))).toEqual([]);

        const buckets = await readdir(join(root, "profiles"));

        for (const bucket of buckets) {
          expect(await readdir(join(root, "profiles", bucket))).toEqual([]);
        }
      },
      { developerMode: developerMode({ stored: true }), self: { maxBytes: 16 } }
    ),
  30_000
);

test("V-119/V-121: a hung Profiler.stop against real Profiles disconnects, discards and releases both slots", () => {
  let disconnects = 0;
  let first = true;

  function hungPost(
    method: "Profiler.enable" | "Profiler.start" | "Profiler.disable",
    callback: (error: Error | null) => void
  ): void;
  function hungPost(
    method: "Profiler.stop",
    callback: (error: Error | null, params: Profiler.StopReturnType) => void
  ): void;
  function hungPost(
    method: "Profiler.enable" | "Profiler.start" | "Profiler.disable" | "Profiler.stop",
    callback:
      | ((error: Error | null) => void)
      | ((error: Error | null, params: Profiler.StopReturnType) => void)
  ): void {
    if (method === "Profiler.stop") return;
    queueMicrotask(() => {
      // SAFETY: Non-stop profiler methods accept only `null` in their callback.
      (callback as (error: Error | null) => void)(null);
    });
  }

  const hungStop: InspectorSession = {
    connect() {},
    disconnect() {
      disconnects += 1;
    },
    post: hungPost,
  };

  return withProfiles(
    async ({ runtime }) => {
      const profiles = await runtime.runPromise(Profiles);

      const error = await runtime.runPromise(profiles.self(TEST_SESSION, 1).pipe(Effect.flip));
      expect(error.code).toBe("E-PROFILE-UNAVAILABLE");
      expect(error.fix).toContain("The Daemon's profiler didn't answer");
      expect(error.fix).toContain("restart the Daemon");
      expect(disconnects).toBe(1);
      expect(await runtime.runPromise(profiles.list(TEST_SESSION))).toEqual([]);

      // Both the single-flight slot and the recording slot are free for the next real capture.
      const next = await runtime.runPromise(profiles.self(TEST_SESSION, 1));
      expect(next.status).toBe("completed");
    },
    {
      developerMode: developerMode({ stored: true }),
      self: {
        createSession: () => {
          if (first) {
            first = false;

            return hungStop;
          }

          return new Session();
        },
        inspectorTimeoutMs: 50,
        secondMs: 10,
      },
    }
  );
}, 30_000);

const pauseGate = () => {
  let markStarted!: () => void;
  let release!: () => void;

  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });

  const released = new Promise<void>((resolve) => {
    release = resolve;
  });

  return { started, released, markStarted, release };
};

test("V-118: revoking Developer Mode or paired-Sweep hold mid-read refuses real MCP profile { id }, Profiles.get and Profiles.list", () => {
  let workerPause: { operation: "get" | "list"; gate: ReturnType<typeof pauseGate> } | null = null;

  const gatedWorker: typeof profileJob = async (job, onChange) => {
    if (workerPause !== null && workerPause.operation === job.operation) {
      const { gate } = workerPause;
      workerPause = null;
      gate.markStarted();
      await gate.released;
    }

    return profileJob(job, onChange);
  };

  return withProfiles(
    async ({ runtime, setDeveloperMode }) => {
      const { profiles, sessions, traces, devMode } = await runtime.runPromise(
        Effect.gen(function* () {
          return {
            profiles: yield* Profiles,
            sessions: yield* TraceSessions,
            traces: yield* TraceStore,
            devMode: yield* DeveloperModeState,
          };
        })
      );

      const ctx = await runtime.runPromise(sessions.session(TEST_SESSION));
      await setDeveloperMode(developerMode({ stored: true, polarisWorkspaceId: ctx.workspaceId }));

      const selfProf = await runtime.runPromise(profiles.self(TEST_SESSION, 1));

      const ordinary = await runtime.runPromise(
        profiles.capture(TEST_SESSION, ["bun", "-e", cpuWork])
      );

      let overlapGate: ReturnType<typeof pauseGate> | null = null;
      let held: HeldRefusal | null = null;

      const gatedTraces: TraceStore["Service"] = {
        ...traces,
        overlapping: (checkout, start, end) =>
          Effect.gen(function* () {
            if (overlapGate !== null) {
              const gate = overlapGate;
              overlapGate = null;
              gate.markStarted();
              yield* Effect.promise(() => gate.released);
            }

            return yield* traces.overlapping(checkout, start, end);
          }),
      };

      const tool = profileTool(TEST_SESSION, {
        ...unavailableSessions,
        profiles: sessionProfileTools(profiles, sessions, gatedTraces, devMode.current, () =>
          Effect.succeed(held)
        ),
      });

      // 1. S-95 race: Developer Mode turns off while overlapping is in flight on profile { id }.
      const offGate = pauseGate();
      overlapGate = offGate;
      const pendingOff = tool.call({ id: selfProf.id });
      await offGate.started;
      await setDeveloperMode(developerMode({ stored: false, polarisWorkspaceId: ctx.workspaceId }));
      offGate.release();
      const offResult = await pendingOff;

      expect(offResult.isError).toBe(true);
      expect(offResult.structuredContent?.code).toBe("E-DEVELOPER-MODE");
      expect(offResult.content[0]!.text).toContain("Fix:");
      expect(offResult.content[0]!.text).not.toContain(selfProf.id);

      // 2. S-95 race: paired-Sweep hold starts while overlapping is in flight on profile { id }.
      await setDeveloperMode(developerMode({ stored: true, polarisWorkspaceId: ctx.workspaceId }));
      const heldGate = pauseGate();
      overlapGate = heldGate;
      const pendingHeld = tool.call({ id: selfProf.id });
      await heldGate.started;
      held = {
        message: "Paired Sweeps are running on Polaris's own traces.",
        fix: "Wait for the paired Sweep to finish, then retry.",
      };
      heldGate.release();
      const heldResult = await pendingHeld;

      expect(heldResult.isError).toBe(true);
      expect(heldResult.structuredContent?.code).toBe("E-SWEEP-INDEPENDENT");
      expect(heldResult.content[0]!.text).toContain("Fix:");
      expect(heldResult.content[0]!.text).not.toContain(selfProf.id);

      // 3. Real Profiles.get worker race: Developer Mode turns off while worker loads detail.
      held = null;
      workerPause = { operation: "get", gate: pauseGate() };
      const getGate = workerPause.gate;

      const pendingGet = runtime.runPromise(
        profiles.get(TEST_SESSION, selfProf.id).pipe(Effect.flip)
      );

      await getGate.started;
      await setDeveloperMode(developerMode({ stored: false, polarisWorkspaceId: ctx.workspaceId }));
      getGate.release();
      const getError = await pendingGet;

      expect(getError.code).toBe("E-PROFILE-UNAVAILABLE");
      expect(getError.fix).toContain("Developer Mode");

      // 4. Real Profiles.list worker race: Developer Mode turns off while worker lists recordings.
      await setDeveloperMode(developerMode({ stored: true, polarisWorkspaceId: ctx.workspaceId }));
      workerPause = { operation: "list", gate: pauseGate() };
      const listGate = workerPause.gate;
      const pendingList = runtime.runPromise(profiles.list(TEST_SESSION));
      await listGate.started;
      await setDeveloperMode(developerMode({ stored: false, polarisWorkspaceId: ctx.workspaceId }));
      listGate.release();
      const listed = await pendingList;

      expect(listed.map((p) => p.id)).toEqual([ordinary.id]);
    },
    {
      developerMode: developerMode({ stored: true }),
      worker: gatedWorker,
      self: { secondMs: 50 },
    }
  );
}, 30_000);
