import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { connectRpc, socketTransport } from "@polaris/client";
import { localEndpoint } from "@polaris/protocol/endpoint";
import {
  ApprovalDecision,
  Command,
  CommandId,
  DomainEvent,
  HostStreamItem,
  LayerRun,
  LessonId,
  NotFound,
  RequestsError,
  ReviewerSettings,
  ReviewSubject,
  RiskSummary,
  RiskSummaryId,
  RiskSummaryKey,
  RiskSummaryLayers,
  RiskSummaryRef,
  Sequence,
  SessionId,
  SessionPlacement,
  SessionStreamItem,
  SHARED_MEMORY_CAPABILITY,
  SHARED_MEMORY_ENABLED_KEY,
  TurnItem,
  UserAccessRequired,
  VoiceError,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Fiber, Option, Redacted, Schedule, Stream } from "effect";
import { RESTART_NOTE } from "../reviewer/recovery.ts";
import { RULES_AFTER_TURN } from "../reviewer/run.ts";
import { EventStore } from "../store/EventStore.ts";
import { makeRepo, removeTempDir, tempDir } from "../git/testing.ts";
import { TEST_USER_KEY } from "./userAccess.testing.ts";

const dirs: Array<string> = [];

afterAll(() => {
  for (const dir of dirs) removeTempDir(dir);
});

/** The production Daemon on the scripted Harness, listening on a socket in a fresh home. */
const startDaemon = async (home = tempDir("polaris-lazy-home-")) => {
  dirs.push(home);
  const socket = localEndpoint(home);

  const daemon = Bun.spawn(
    [process.execPath, resolve(import.meta.dir, "../main.ts"), "serve", "--foreground"],
    {
      env: {
        ...process.env,
        POLARIS_HOME: home,
        POLARIS_HOST_SOCKET: socket,
        POLARIS_BENCH_HARNESS: "1",
        // Usage reads no logs but these empty ones.
        CLAUDE_CONFIG_DIR: join(home, "claude"),
        CODEX_HOME: join(home, "codex"),
        POLARIS_SESSION_ID: undefined,
        POLARIS_BINARY: undefined,
      },
      stdout: "pipe",
      stderr: "pipe",
    }
  );

  const reader = daemon.stdout.getReader();
  let logs = "";

  while (!logs.includes("Daemon listening on")) {
    const chunk = await reader.read();

    if (chunk.done)
      throw new Error(`Daemon stopped: ${logs}\n${await new Response(daemon.stderr).text()}`);
    logs += new TextDecoder().decode(chunk.value);
  }

  reader.releaseLock();

  return { daemon, socket };
};

test("the production Daemon serves Shared Memory without creating an idle or empty store", async () => {
  const home = tempDir("polaris-memory-home-");
  const { daemon, socket } = await startDaemon(home);
  const store = join(home, "shared-memory");

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { client } = yield* connectRpc(yield* socketTransport(socket));

          const hello = yield* client.hello({
            clientName: "shared-memory-test",
            clientVersion: "0",
            deviceLabel: "test",
            ...TEST_USER_KEY,
            capabilities: [],
          });

          expect(hello.capabilities).toContain(SHARED_MEMORY_CAPABILITY);
          expect(existsSync(store)).toBe(false);
          const view = { workspaceId: null };
          expect(yield* Effect.flip(client["memory.preview"](view))).toMatchObject({
            reason: "disabled",
          });
          yield* client["settings.set"]({ key: SHARED_MEMORY_ENABLED_KEY, value: true });
          expect(yield* client["memory.preview"](view)).toEqual({ markdown: "" });
          expect(yield* client["memory.search"](view)).toEqual({ lessons: [], truncated: false });
          expect(existsSync(store)).toBe(false);
        })
      )
    );
  } finally {
    daemon.kill();
    await daemon.exited;
  }
});

const memoryProbe = "report test startup brief digest";

const memoryNote = { title: "Release heading", body: "Use the synthetic Beacon marker." };

const rememberProbe = `polaris tool remember ${JSON.stringify(memoryNote)}`;

const emptyProbe = "polaris tool recall {}";

const recallProbe = 'polaris tool recall {"id":"L-1"}';

type SocketClient = Effect.Success<ReturnType<typeof connectRpc>>["client"];

const waitForMemoryTurn = (client: SocketClient, sessionId: SessionId, prompt: string) =>
  client.subscribeSession({ sessionId, afterSequence: Sequence.make(0), turnLimit: null }).pipe(
    Stream.filter(SessionStreamItem.guards.Event),
    Stream.map(({ envelope }) => envelope.event),
    Stream.takeUntil(
      (event) => DomainEvent.guards.TurnEnded(event) && event.turn.prompt === prompt
    ),
    Stream.runCollect,
    Effect.map((events) => {
      const ended = events.at(-1);

      if (!DomainEvent.guards.TurnEnded(ended) || ended.turn.status !== "completed")
        throw new Error(`Scripted turn did not complete: ${prompt}`);

      return events.flatMap((event) =>
        DomainEvent.guards.TurnItemCompleted(event) && event.turnId === ended.turn.id
          ? [event.item]
          : []
      );
    }),
    Effect.timeout("15 seconds")
  );

const waitForMemoryApproval = (client: SocketClient, sessionId: SessionId) =>
  client.subscribeSession({ sessionId, afterSequence: Sequence.make(0), turnLimit: null }).pipe(
    Stream.filter(SessionStreamItem.guards.Event),
    Stream.map(({ envelope }) => envelope.event),
    Stream.filter(DomainEvent.guards.ApprovalRequested),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.map(({ request }) => request),
    Effect.timeout("15 seconds")
  );

const hasCommittedFence = (home: string, sessionId: SessionId) => {
  const db = new Database(join(home, "state.sqlite"), { readonly: true });

  try {
    return (
      db.query("SELECT 1 FROM private_memory_exposures WHERE session_id = ?").get(sessionId) !==
      null
    );
  } finally {
    db.close();
  }
};

test("the served Daemon shares one private store across MCP, fresh startup and the owner preview", async () => {
  const repo = await makeRepo();
  dirs.push(repo);
  const home = tempDir("pl-memory-live-");
  const { daemon, socket } = await startDaemon(home);
  const source = SessionId.make("memory-source");
  const empty = SessionId.make("memory-empty");
  const fresh = SessionId.make("memory-fresh");
  const disabled = SessionId.make("memory-disabled");

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { client } = yield* connectRpc(yield* socketTransport(socket));

          const hello = {
            clientName: "shared-memory-test",
            clientVersion: "0",
            deviceLabel: "test",
            capabilities: [],
          };

          yield* client.hello({ ...hello, ...TEST_USER_KEY });

          const dispatch = (command: Command) =>
            client.dispatch({ commandId: CommandId.make(crypto.randomUUID()), command });

          yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: "pilot" }));

          const host = yield* client
            .subscribeHost({ afterSequence: null })
            .pipe(
              Stream.filter(HostStreamItem.guards.Snapshot),
              Stream.runHead,
              Effect.map(Option.getOrThrow)
            );

          const workspaceId = host.workspaces.find((workspace) => workspace.name === "pilot")!.id;
          const view = { workspaceId };

          const start = (sessionId: SessionId, prompt: string) =>
            dispatch(
              Command.cases.StartSession.make({
                sessionId,
                workspaceId,
                harness: "codex",
                placement: SessionPlacement.cases.InPlace.make({}),
                permissionMode: "supervised",
                model: null,
                effort: null,
                prompt,
                attachments: [],
              })
            ).pipe(Effect.andThen(waitForMemoryTurn(client, sessionId, prompt)));

          const send = (sessionId: SessionId, prompt: string) =>
            dispatch(
              Command.cases.SendTurn.make({
                sessionId,
                prompt,
                attachments: [],
              })
            ).pipe(Effect.andThen(waitForMemoryTurn(client, sessionId, prompt)));

          const setEnabled = (value: boolean) =>
            client["settings.set"]({ key: SHARED_MEMORY_ENABLED_KEY, value });

          expect(yield* start(source, emptyProbe)).toMatchObject([
            { text: "No Polaris tool named recall." },
          ]);
          yield* setEnabled(true);
          expect(yield* start(empty, emptyProbe)).toMatchObject([
            { name: "recall", status: "completed" },
          ]);
          expect(existsSync(join(home, "shared-memory"))).toBe(false);
          expect(yield* send(source, rememberProbe)).toMatchObject([
            { name: "remember", status: "completed" },
          ]);
          const stored = yield* client["memory.read"]({ ...view, id: LessonId.make("L-1") });
          expect(stored).toMatchObject({ ...memoryNote, sourceTurn: { sessionId: source } });

          const protectedLesson = yield* client["memory.revise"]({
            id: stored.id,
            expectedRevision: stored.revision,
            ...memoryNote,
            body: "Use the owner-reviewed Beacon heading.",
          });

          expect(hasCommittedFence(home, source)).toBe(false);
          const revised = { ...memoryNote, body: "Use the approved Beacon heading." };

          const edit = `polaris tool remember ${JSON.stringify({
            id: protectedLesson.id,
            expectedRevision: protectedLesson.revision,
            ...revised,
          })}`;

          const writing = yield* send(source, edit).pipe(Effect.forkScoped);
          const approval = yield* waitForMemoryApproval(client, source);
          expect(approval.questions[0]?.question).toContain(protectedLesson.body);
          expect(hasCommittedFence(home, source)).toBe(true);
          yield* dispatch(
            Command.cases.RespondToApproval.make({
              sessionId: source,
              requestId: approval.id,
              decision: ApprovalDecision.cases.Answer.make({ text: "Apply this change" }),
            })
          );
          expect(yield* Fiber.join(writing)).toMatchObject([
            { name: "remember", status: "completed" },
          ]);
          expect(yield* client["memory.read"]({ ...view, id: stored.id })).toMatchObject({
            ...revised,
            revision: 3,
            sourceTurn: stored.sourceTurn,
          });
          expect(yield* send(source, recallProbe)).toMatchObject([
            { name: "recall", status: "completed" },
          ]);

          const { markdown } = yield* client["memory.preview"](view);
          expect(markdown).toContain(revised.body);
          const digest = createHash("sha256").update(markdown).digest("hex");
          expect(yield* start(fresh, memoryProbe)).toMatchObject([
            { text: `Startup brief digest: ${digest}` },
          ]);

          const { client: socketOnly } = yield* connectRpc(yield* socketTransport(socket));
          yield* socketOnly.hello(hello);
          expect(yield* Effect.flip(socketOnly["memory.preview"](view))).toBeInstanceOf(
            UserAccessRequired
          );
          yield* setEnabled(false);
          expect(yield* start(disabled, memoryProbe)).toMatchObject([
            { text: "Startup brief digest: none" },
          ]);
        })
      )
    );
  } finally {
    daemon.kill();
    await daemon.exited;
  }

  const fences = await Effect.runPromise(
    EventStore.use(({ memoryPrivacy }) =>
      Effect.sync(() => [source, empty, fresh, disabled].map(memoryPrivacy.exposed))
    ).pipe(Effect.provide(EventStore.layerSqlite(join(home, "state.sqlite"))))
  );

  expect(fences).toEqual([true, false, true, false]);
}, 60_000);

test("the first Usage, Reviewer, accept, voice and Origins requests after start load and answer", async () => {
  const { daemon, socket } = await startDaemon();

  try {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { client } = yield* connectRpc(yield* socketTransport(socket));

          const hello = yield* client.hello({
            clientName: "lazy-test",
            clientVersion: "0",
            deviceLabel: "test",
            ...TEST_USER_KEY,
            capabilities: [
              "usage",
              "review.reviewer-settings",
              "session.accept",
              "voice",
              "origins",
            ],
          });

          // The lazy Requests handlers answer, not the Unsupported fallbacks.
          const requests = yield* client["requests.sendLog.page"]({
            sessionId: SessionId.make("no-such-session"),
          }).pipe(Effect.flip);

          const now = new Date().toISOString();

          const usage = yield* client["usage.query"]({
            from: new Date(Date.now() - 3_600_000).toISOString(),
            to: now,
            harness: null,
            sessionId: null,
          });

          yield* client["review.setReviewerSettings"]({
            settings: ReviewerSettings.make({ default: null, workspaces: {}, onSessions: false }),
          });

          const reviewer = yield* client["review.reviewerSettings"]({ workspaceId: null });

          const accept = yield* client["session.acceptPlan"]({
            sessionId: SessionId.make("no-such-session"),
            throughTurnId: null,
          }).pipe(Effect.flip);

          // A malformed key is refused before the secrets store is read or written.
          const voice = yield* client["voice.setKey"]({
            provider: "deepgram",
            key: Redacted.make("not a key"),
          }).pipe(Effect.flip);

          // Origins answers for itself: the placeholder can't tell a missing Workspace.
          const blame = yield* client["git.blame"]({
            workspaceId: WorkspaceId.make("no-such-workspace"),
            path: "README.md",
            startLine: 1,
            endLine: 1,
          }).pipe(Effect.flip);

          return {
            usage,
            reviewer,
            accept,
            voice,
            requests,
            blame,
            capabilities: hello.capabilities,
          };
        })
      )
    );

    expect(result.usage.buckets).toEqual([]);
    expect(result.reviewer.settings.onSessions).toBe(false);
    expect(result.accept._tag).toBe("NotFound");
    expect(result.voice).toBeInstanceOf(VoiceError);
    expect(result.voice).toMatchObject({ reason: "invalid-key" });
    expect(result.capabilities).toContain("requests");
    expect(result.requests).toBeInstanceOf(RequestsError);
    expect(result.requests).toMatchObject({ code: "E-INPUT" });
    expect(result.blame).toBeInstanceOf(NotFound);
    expect(result.blame).toMatchObject({ what: "workspace" });
  } finally {
    daemon.kill();
    await daemon.exited;
  }
}, 60_000);

test("a Turn that changes files starts its Rules-only Risk Summary, loading the Reviewer", async () => {
  const repo = await makeRepo();
  dirs.push(repo);
  const { daemon, socket } = await startDaemon();
  const sessionId = SessionId.make("lazy-reviewer-session");
  let commands = 0;

  try {
    const summary = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { client } = yield* connectRpc(yield* socketTransport(socket));

          yield* client.hello({
            clientName: "lazy-test",
            clientVersion: "0",
            deviceLabel: "test",
            ...TEST_USER_KEY,
            capabilities: ["review.risk-summary", "review.latest-summary"],
          });

          const dispatch = (command: Command) =>
            client.dispatch({ commandId: CommandId.make(`lazy-${++commands}`), command });

          yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: "lazy" }));

          const snapshot = yield* client
            .subscribeHost({ afterSequence: null })
            .pipe(Stream.filter(HostStreamItem.guards.Snapshot), Stream.runHead);

          const workspace = Option.getOrThrow(snapshot).workspaces.find((w) => w.name === "lazy");

          yield* dispatch(
            Command.cases.StartSession.make({
              sessionId,
              workspaceId: workspace!.id,
              harness: "codex",
              placement: SessionPlacement.cases.InPlace.make({}),
              permissionMode: "supervised",
              model: null,
              effort: null,
              prompt: `bench:${JSON.stringify({ items: 1, deltasPerItem: 0, touchFiles: 1 })}`,
              attachments: [],
            })
          );

          // The Turn's `after` checkpoint is the head its Risk Summary is cached under.
          const after = yield* client
            .subscribeSession({ sessionId, afterSequence: null, turnLimit: null })
            .pipe(
              Stream.flatMap((item) =>
                SessionStreamItem.guards.Event(item) &&
                DomainEvent.guards.CheckpointRecorded(item.envelope.event) &&
                item.envelope.event.ref.endsWith("/after")
                  ? Stream.make(item.envelope.event.commit)
                  : Stream.empty
              ),
              Stream.runHead,
              Effect.map(Option.getOrThrow)
            );

          const latest = client["review.riskSummary"]({
            ref: RiskSummaryRef.cases.LatestAt.make({ repo, head: after }),
          });

          return yield* latest.pipe(
            Effect.repeat({
              until: (found) => found !== null,
              schedule: Schedule.spaced("100 millis"),
            }),
            Effect.timeout("20 seconds")
          );
        })
      )
    );

    expect(summary?.subject).toMatchObject({ sessionId });
    expect(summary?.layers.agent.note).toBe(RULES_AFTER_TURN);
  } finally {
    daemon.kill();
    await daemon.exited;
  }
}, 60_000);

test("a restart that left a Risk Summary running fails it on start, before any Reviewer request", async () => {
  const home = tempDir("polaris-lazy-home-");
  const summaryId = RiskSummaryId.make("rs_abandoned");

  const abandoned = RiskSummary.make({
    id: summaryId,
    key: RiskSummaryKey.make({ repo: "repo", mergeBase: "base", head: "head", since: null }),
    workspaceId: WorkspaceId.make("workspace"),
    subject: ReviewSubject.cases.SessionTurns.make({
      sessionId: SessionId.make("author"),
      firstTurnId: null,
      lastTurnId: null,
    }),
    checkoutId: null,
    status: "running",
    layers: RiskSummaryLayers.make({
      rules: LayerRun.make({ status: "running", note: null }),
      agent: LayerRun.make({ status: "pending", note: null }),
    }),
    reviewer: null,
    findings: [],
    cost: null,
    note: null,
    startedAt: new Date(0).toISOString(),
    endedAt: null,
  });

  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([DomainEvent.cases.RiskSummaryStarted.make({ summary: abandoned })]),
      });
    }).pipe(Effect.provide(EventStore.layerSqlite(join(home, "state.sqlite"))))
  );

  const { daemon, socket } = await startDaemon(home);

  try {
    const recovered = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { client } = yield* connectRpc(yield* socketTransport(socket));

          yield* client.hello({
            clientName: "lazy-test",
            clientVersion: "0",
            deviceLabel: "test",
            ...TEST_USER_KEY,
            capabilities: ["review.risk-summary"],
          });

          return yield* client["review.riskSummary"]({
            ref: RiskSummaryRef.cases.ById.make({ summaryId }),
          });
        })
      )
    );

    expect(recovered).toMatchObject({ status: "failed", note: RESTART_NOTE });
  } finally {
    daemon.kill();
    await daemon.exited;
  }
}, 60_000);

// Windows can't verify a loopback port's owner, so this Send would wait on an Origin Approval.
test.skipIf(process.platform === "win32")(
  "a served Daemon's agent sends through send_request into the Send Log the Desktop reads",
  async () => {
    const repo = await makeRepo();
    dirs.push(repo);
    const home = tempDir("polaris-lazy-home-");
    const { daemon, socket } = await startDaemon(home);
    const app = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("pong") });
    const sessionId = SessionId.make("lazy-requests-session");
    const url = `http://127.0.0.1:${app.port}/ping`;
    let commands = 0;

    try {
      // Nothing loads Requests until an agent or the Desktop uses them.
      expect(existsSync(join(home, "requests.sqlite"))).toBe(false);

      const result = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const { client } = yield* connectRpc(yield* socketTransport(socket));

            yield* client.hello({
              clientName: "lazy-test",
              clientVersion: "0",
              deviceLabel: "test",
              ...TEST_USER_KEY,
              capabilities: [],
            });

            const dispatch = (command: Command) =>
              client.dispatch({ commandId: CommandId.make(`lazy-rq-${++commands}`), command });

            yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: "lazy" }));

            const snapshot = yield* client
              .subscribeHost({ afterSequence: null })
              .pipe(Stream.filter(HostStreamItem.guards.Snapshot), Stream.runHead);

            const workspace = Option.getOrThrow(snapshot).workspaces.find((w) => w.name === "lazy");

            yield* dispatch(
              Command.cases.StartSession.make({
                sessionId,
                workspaceId: workspace!.id,
                harness: "claude",
                placement: SessionPlacement.cases.InPlace.make({}),
                permissionMode: "supervised",
                model: null,
                effort: null,
                prompt: `polaris tool send_request ${JSON.stringify({ method: "GET", url })}`,
                attachments: [],
              })
            );

            const call = yield* client
              .subscribeSession({ sessionId, afterSequence: null, turnLimit: null })
              .pipe(
                Stream.flatMap((item) =>
                  SessionStreamItem.guards.Event(item) &&
                  DomainEvent.guards.TurnItemCompleted(item.envelope.event) &&
                  TurnItem.guards.ToolCall(item.envelope.event.item)
                    ? Stream.make(item.envelope.event.item)
                    : Stream.empty
                ),
                Stream.runHead,
                Effect.map(Option.getOrThrow),
                Effect.timeout("20 seconds")
              );

            const page = yield* client["requests.sendLog.page"]({ sessionId });

            return { call, page };
          })
        )
      );

      expect(result.call).toMatchObject({ name: "send_request", status: "completed" });
      expect(result.page.sends).toHaveLength(1);
      expect(result.page.sends[0]).toMatchObject({
        url,
        status: 200,
        responseBody: "pong",
        by: { kind: "agent", sessionId },
      });
    } finally {
      await app.stop(true);
      daemon.kill();
      await daemon.exited;
    }
  },
  60_000
);
