/**
 * Schedules end to end (ENG-1512): the production Daemon on the scripted bench Harness, driven
 * over its socket as the Desktop App would, and an agent calling the MCP `schedule` tool.
 */
import { afterAll, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { connectRpc, socketTransport } from "@polaris/client";
import {
  Actor,
  ApprovalDecision,
  Command,
  CommandId,
  DomainEvent,
  HostStreamItem,
  type Schedule,
  ScheduleId,
  SchedulePlacement,
  ScheduleRule,
  ScheduleTarget,
  SessionId,
  SessionPlacement,
  SessionStreamItem,
  Starter,
  TurnItem,
  type WorkspaceId,
} from "@polaris/protocol";
import { localEndpoint } from "@polaris/protocol/endpoint";
import { Effect, Option, Predicate, Schedule as Spacing, Stream } from "effect";
import { makeRepo, removeTempDir, tempDir } from "../git/testing.ts";
import { TEST_USER_KEY } from "../transport/userAccess.testing.ts";

const dirs: Array<string> = [];

afterAll(() => {
  for (const dir of dirs) removeTempDir(dir);
});

type Daemon = ReturnType<typeof Bun.spawn>;

/** The production Daemon on the scripted Harness, in `home`; a second call there is a restart. */
const startDaemon = async (home: string) => {
  const socket = localEndpoint(home);

  const daemon = Bun.spawn(
    [process.execPath, resolve(import.meta.dir, "../main.ts"), "serve", "--foreground"],
    {
      env: {
        ...process.env,
        POLARIS_HOME: home,
        POLARIS_HOST_SOCKET: socket,
        POLARIS_BENCH_HARNESS: "1",
        CLAUDE_CONFIG_DIR: join(home, "claude"),
        CODEX_HOME: join(home, "codex"),
        POLARIS_SESSION_ID: undefined,
        POLARIS_BINARY: undefined,
      },
      stdout: "pipe",
      stderr: "pipe",
    }
  );

  const output = { stdout: "", stderr: "" };

  // Both pipes are read to the end, so a chatty Daemon never blocks on a full one.
  const drain = async (stream: ReadableStream<Uint8Array>, into: "stdout" | "stderr") => {
    const decoder = new TextDecoder();

    for await (const chunk of stream) output[into] += decoder.decode(chunk);
  };

  void drain(daemon.stdout, "stdout");
  void drain(daemon.stderr, "stderr");

  while (!output.stdout.includes("Daemon listening on")) {
    if (daemon.exitCode !== null)
      throw new Error(`Daemon stopped: ${output.stdout}\n${output.stderr}`);
    await Bun.sleep(50);
  }

  return { daemon, socket, output };
};

const stop = async (daemon: Daemon) => {
  daemon.kill("SIGTERM");
  await daemon.exited;
};

const freshHome = async () => {
  const home = tempDir("polaris-schedules-e2e-");
  const repo = await makeRepo();

  dirs.push(home, repo);

  return { home, repo };
};

/** Connects as the user's Desktop App, announcing `schedules`. */
const connect = (socket: string) =>
  Effect.gen(function* () {
    const { client } = yield* connectRpc(yield* socketTransport(socket));

    yield* client.hello({
      clientName: "schedules-e2e",
      clientVersion: "0",
      deviceLabel: "test",
      ...TEST_USER_KEY,
      capabilities: ["schedules", "session.grants", "session.queued-turns"],
    });

    return client;
  });

type RpcClient = Effect.Success<ReturnType<typeof connect>>;

const commandId = () => CommandId.make(crypto.randomUUID());

const registerWorkspace = (client: RpcClient, repo: string) =>
  Effect.gen(function* () {
    yield* client.dispatch({
      commandId: commandId(),
      command: Command.cases.RegisterWorkspace.make({ path: repo, name: "webapp" }),
    });

    const snapshot = yield* client
      .subscribeHost({ afterSequence: null })
      .pipe(Stream.filter(HostStreamItem.guards.Snapshot), Stream.runHead);

    return Option.getOrThrow(snapshot).workspaces.find((w) => w.name === "webapp")!.id;
  });

/** The host Snapshot, with its sessions and Schedules. */
const hostSnapshot = (client: RpcClient) =>
  client
    .subscribeHost({ afterSequence: null })
    .pipe(
      Stream.filter(HostStreamItem.guards.Snapshot),
      Stream.runHead,
      Effect.map(Option.getOrThrow)
    );

/** Polls `read` until it gives a value, for at most `ms`. */
const poll = <A, E>(read: Effect.Effect<A | undefined, E>, ms: number, what: string) =>
  read.pipe(
    Effect.repeat({
      until: (found) => found !== undefined,
      schedule: Spacing.spaced("250 millis"),
    }),
    Effect.timeoutOrElse({
      duration: ms,
      orElse: () => Effect.die(new Error(`Timed out waiting for ${what}`)),
    }),
    // SAFETY: the repeat above ends only once `read` gave a value.
    Effect.map((found) => found as A)
  );

const scheduleIn = (client: RpcClient, id: ScheduleId) =>
  client["schedules.list"]({}).pipe(
    Effect.map((list) => list.schedules.find((schedule) => schedule.id === id))
  );

const sessionsStartedBy = (client: RpcClient, id: ScheduleId) =>
  hostSnapshot(client).pipe(
    Effect.map((snapshot) =>
      snapshot.sessions.filter(
        ({ session }) =>
          Predicate.isTagged(session.starter, "Schedule") && session.starter.scheduleId === id
      )
    )
  );

const newSessionTarget = ScheduleTarget.cases.NewSession.make({
  start: {
    harness: "claude",
    model: null,
    effort: null,
    permissionMode: "supervised",
    placement: SchedulePlacement.cases.InPlace.make({}),
  },
});

/** The next whole UTC minute at least 15 s away, as a weekly cron and the instant it names. */
const nextWeeklyMinute = () => {
  const at = new Date(Math.ceil((Date.now() + 15_000) / 60_000) * 60_000);

  return {
    at,
    cron: `${at.getUTCMinutes()} ${at.getUTCHours()} * * ${at.getUTCDay()}`,
  };
};

const run = <A, E>(effect: Effect.Effect<A, E, import("effect").Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect));

test("a weekly Schedule made over the RPC starts a new session at its time, Starter Schedule", async () => {
  const { home, repo } = await freshHome();
  const { daemon, socket } = await startDaemon(home);
  const id = ScheduleId.make("e2e-weekly");
  const { at, cron } = nextWeeklyMinute();

  try {
    await run(
      Effect.gen(function* () {
        const client = yield* connect(socket);
        const workspaceId = yield* registerWorkspace(client, repo);

        const created = yield* client["schedules.create"]({
          scheduleId: id,
          workspaceId,
          message: "Check the nightly build",
          rule: ScheduleRule.cases.Cron.make({ expression: cron }),
          zone: "UTC",
          target: newSessionTarget,
          commandId: commandId(),
        });

        // The live scheduler answered, not the Unsupported defaults (b9e288c3a).
        expect(created.nextFiringAt).toBe(at.toISOString());
        expect((yield* hostSnapshot(client)).schedules?.map((s) => s.id)).toEqual([id]);

        const [started] = yield* poll(
          sessionsStartedBy(client, id).pipe(Effect.map((s) => (s.length > 0 ? s : undefined))),
          at.getTime() - Date.now() + 30_000,
          "the firing's session"
        );

        const fired = yield* poll(
          scheduleIn(client, id).pipe(Effect.map((s) => (s?.lastFiring === null ? undefined : s))),
          10_000,
          "the firing"
        );

        expect(started!.session.workspaceId).toBe(workspaceId);
        expect(fired.lastFiring).toMatchObject({ scheduledFor: at.toISOString(), manual: false });
        expect(Predicate.isTagged(fired.lastFiring?.outcome, "Fired")).toBe(true);
        expect(fired.lastFiring?.outcome).toMatchObject({ sessionId: started!.session.id });
        expect(fired.state).toBe("active");
        expect(fired.nextFiringAt).toBe(new Date(at.getTime() + 7 * 86_400_000).toISOString());
        expect(yield* sessionsStartedBy(client, id)).toHaveLength(1);
      })
    );
  } finally {
    await stop(daemon);
  }
}, 150_000);

test("an agent schedules a one-off into its own session after the Grant Approval, and the Turn arrives", async () => {
  const { home, repo } = await freshHome();
  const { daemon, socket } = await startDaemon(home);
  const sessionId = SessionId.make("e2e-agent");
  const message = "Look at the deploy again";
  const at = new Date(Date.now() + 25_000);

  const script = {
    items: 0,
    deltasPerItem: 0,
    mcpCalls: [
      {
        tool: "schedule",
        arguments: { message, at: at.toISOString(), target: "own", requestId: "e2e-own" },
      },
    ],
  };

  try {
    await run(
      Effect.gen(function* () {
        const client = yield* connect(socket);
        const workspaceId: WorkspaceId = yield* registerWorkspace(client, repo);

        yield* client.dispatch({
          commandId: commandId(),
          command: Command.cases.StartSession.make({
            sessionId,
            workspaceId,
            harness: "claude",
            placement: SessionPlacement.cases.InPlace.make({}),
            permissionMode: "supervised",
            model: null,
            effort: null,
            prompt: `bench:${JSON.stringify(script)}`,
            attachments: [],
          }),
        });

        const events: Array<DomainEvent> = [];

        yield* client.subscribeSession({ sessionId, afterSequence: null, turnLimit: null }).pipe(
          Stream.runForEach((item) =>
            Effect.sync(() => {
              if (SessionStreamItem.guards.Event(item)) events.push(item.envelope.event);
            })
          ),
          Effect.forkScoped
        );

        const approval = yield* poll(
          Effect.sync(() => events.find(DomainEvent.guards.ApprovalRequested)?.request),
          30_000,
          "the schedule Grant Approval"
        );

        expect(JSON.stringify(approval)).toContain("schedule");
        yield* client.dispatch({
          commandId: commandId(),
          command: Command.cases.RespondToApproval.make({
            sessionId,
            requestId: approval.id,
            decision: ApprovalDecision.cases.Allow.make({ remember: false }),
          }),
        });

        const answer = yield* poll(
          Effect.sync(() =>
            events
              .flatMap((e) => (DomainEvent.guards.TurnItemCompleted(e) ? [e.item] : []))
              .find(
                (item) => TurnItem.guards.ToolCall(item) && item.name === "mcp__polaris__schedule"
              )
          ),
          30_000,
          "the schedule tool's answer"
        );

        expect(JSON.stringify(answer)).toContain("Scheduled s");
        expect(JSON.stringify(answer)).not.toContain('isError":true');

        const [schedule] = (yield* client["schedules.list"]({})).schedules;

        expect(schedule).toMatchObject({
          message,
          target: ScheduleTarget.cases.OwnSession.make({ sessionId }),
          creator: Starter.cases.AgentSession.make({ sessionId }),
        });
        expect(Predicate.isTagged(schedule!.authority, "Agent")).toBe(true);

        const arrived = yield* poll(
          Effect.sync(
            () =>
              events
                .filter(DomainEvent.guards.TurnStarted)
                .find((e) => Predicate.isTagged(e.actor ?? e.turn.actor, "Schedule"))?.turn
          ),
          at.getTime() - Date.now() + 30_000,
          "the scheduled Turn"
        );

        expect(arrived.prompt).toContain(message);
        expect(arrived.actor).toEqual(
          Actor.cases.Schedule.make({ scheduleId: schedule!.id, scheduledFor: at.toISOString() })
        );

        const fired = yield* poll(
          scheduleIn(client, schedule!.id).pipe(
            Effect.map((s) => (s?.state === "done" ? s : undefined))
          ),
          15_000,
          "the one-off to be done"
        );

        expect(Predicate.isTagged(fired.lastFiring?.outcome, "Fired")).toBe(true);
        expect(fired.lastFiring?.outcome).toMatchObject({ sessionId });
      })
    );
  } finally {
    await stop(daemon);
  }
}, 150_000);

test("a Daemon restarted across a due time fires the occurrence once, inside its grace period", async () => {
  const { home, repo } = await freshHome();
  const id = ScheduleId.make("e2e-restart");
  const at = new Date(Date.now() + 8_000);
  let workspaceId: WorkspaceId | undefined;

  const first = await startDaemon(home);

  try {
    await run(
      Effect.gen(function* () {
        const client = yield* connect(first.socket);

        workspaceId = yield* registerWorkspace(client, repo);
        yield* client["schedules.create"]({
          scheduleId: id,
          workspaceId,
          message: "Summarise the overnight failures",
          rule: ScheduleRule.cases.Once.make({ at: at.toISOString() }),
          zone: "UTC",
          graceSeconds: 300,
          target: newSessionTarget,
          commandId: commandId(),
        });
      })
    );
  } finally {
    await stop(first.daemon);
  }

  expect(Date.now()).toBeLessThan(at.getTime());
  await Bun.sleep(at.getTime() - Date.now() + 2_000);

  const second = await startDaemon(home);

  try {
    await run(
      Effect.gen(function* () {
        const client = yield* connect(second.socket);

        const fired: Schedule = yield* poll(
          scheduleIn(client, id).pipe(Effect.map((s) => (s?.state === "done" ? s : undefined))),
          30_000,
          "the restarted Daemon's firing"
        );

        expect(fired.lastFiring).toMatchObject({ scheduledFor: at.toISOString(), missed: 0 });
        expect(Predicate.isTagged(fired.lastFiring?.outcome, "Fired")).toBe(true);
        expect(Date.parse(fired.lastFiring!.at)).toBeGreaterThan(at.getTime());
        expect(Date.parse(fired.lastFiring!.at)).toBeLessThan(at.getTime() + 300_000);

        // Once: the firing is settled with nothing pending, so no second send can follow it.
        expect(fired.pending).toEqual([]);

        const sessions = yield* sessionsStartedBy(client, id);

        expect(sessions).toHaveLength(1);
        expect(sessions[0]!.session.workspaceId).toBe(workspaceId!);
      })
    );
  } finally {
    await stop(second.daemon);
  }
}, 120_000);
