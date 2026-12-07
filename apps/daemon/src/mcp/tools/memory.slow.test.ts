import { expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  Actor,
  ApprovalDecision,
  AttemptId,
  DomainEvent,
  Command,
  Constellation,
  ConstellationId,
  ConstellationSettings,
  LessonAuthor,
  LessonId,
  LessonRevision,
  LessonScope,
  PersonId,
  ShareId,
  SessionId,
  SessionPlacement,
  SHARED_MEMORY_ENABLED_KEY,
  SharedMemoryError,
  Timestamp,
  type Lesson,
  type RequestId,
  Starter,
} from "@polaris/protocol";
import { Deferred, Effect, Fiber, Layer, Option, Result, type Schema, type Scope } from "effect";
import { Rpc } from "effect/rpc";
import { Engine } from "../../engine/Engine.ts";
import { A, AT, HOST, LEAD, draft } from "../../engine/constellation.testing.ts";
import { confirms } from "../../engine/Engine.interrupt.testing.ts";
import { dispatchForClient } from "../../engine/rpc.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver as fakeDriver,
  makeFakes as engineBoundaryFakes,
  waitFor,
} from "../../engine/testing.ts";
import { attachConstellation } from "../../harness/constellation/attachment.ts";
import { emptyPlan, planItem } from "../../push/plan.ts";
import { event, snapshot, synchronized } from "../../push/push.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { hostSettings } from "../../settings/index.ts";
import {
  MemorySessionPrivacy,
  sharedMemoryEligibilityLayerAt,
} from "../../sharedMemory/sessionEligibility.ts";
import {
  SharedMemory,
  type LessonMutation,
  type MemoryApprovalChange,
  type MemoryWriteGuard,
} from "../../sharedMemory/service.ts";
import { sharedMemoryLayer } from "../../sharedMemory/store/index.ts";
import { RequestShare } from "../../shares/connection.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConnectionActor, userActor } from "../../transport/actor.ts";
import { ConnectionUserAccess } from "../../userAccess/connection.ts";
import { McpBinding } from "../binding.ts";
import { mcpHttp } from "../http.ts";
import { fakeCommands } from "../testing.ts";
import { McpTokens } from "../tokens.ts";

const SESSION = SessionId.make("memory-http-test");

const OLD_TEXT = "private saved release convention";

const CON = ConstellationId.make("memory-http-test");

const failure = (reason: SharedMemoryError["reason"]) =>
  Effect.fail(new SharedMemoryError({ reason, message: OLD_TEXT, fix: OLD_TEXT }));

const guardedFakeWrite = <A>(guard: MemoryWriteGuard, write: Effect.Effect<A, SharedMemoryError>) =>
  guard((verify) =>
    Effect.try({
      try: verify,
      catch: (cause) =>
        cause instanceof SharedMemoryError
          ? cause
          : new SharedMemoryError({
              reason: "storage",
              message: "Could not write fixture",
              fix: "Check the test fixture.",
            }),
    }).pipe(Effect.andThen(write))
  );

const fixture = (confirmStop = false, realStore = false) => {
  const root = newTempDir("pl-m-memory-", { short: true });
  const settingsPath = join(root, "host-settings.json");
  const settings = hostSettings(settingsPath);

  const driver = fakeDriver("codex", {
    onInterrupt: (harness) => (confirmStop ? confirms(harness) : []),
  });

  const controls = {
    private: true,
    fence: true,
    exposures: 0,
    empty: false,
    rejectRevision: false,
    readCalls: 0,
    applied: 0,
    owner: true,
    ownerChecks: Number.POSITIVE_INFINITY,
    pausePrivacy: Effect.void,
    pauseWrite: Effect.void,
  };

  const ask = (
    requestId: RequestId,
    role: "owner" | "unenrolled" | "agent" | "teammate",
    text = "Apply this change"
  ) =>
    Effect.gen(function* () {
      const peer = new Rpc.ServerClient(1)
        .annotate(
          ConnectionActor,
          role === "agent" ? { kind: "agentSession", sessionId: SESSION } : userActor
        )
        .annotate(ConnectionUserAccess, {
          holds: () => role !== "unenrolled" && controls.owner && controls.ownerChecks-- > 0,
          refused: () => false,
        });

      const respond = dispatchForClient(yield* Engine, peer, {
        commandId: cid(),
        command: Command.cases.RespondToApproval.make({
          sessionId: SESSION,
          requestId,
          decision: ApprovalDecision.cases.Answer.make({ text }),
        }),
      });

      return yield* role !== "teammate"
        ? respond
        : respond.pipe(
            Effect.provideService(RequestShare, {
              actor: Actor.cases.Teammate.make({
                shareId: ShareId.make("test-share"),
                personId: PersonId.make("teammate"),
                name: "Teammate",
              }),
              grant: ["read", "approve"],
              role: "contributor",
            })
          );
    });

  const privacy = Layer.succeed(MemorySessionPrivacy)({
    serialize: (effect) => effect,
    isPrivate: () =>
      Effect.suspend(() => {
        const pause = controls.pausePrivacy;
        controls.pausePrivacy = Effect.void;

        return pause.pipe(Effect.map(() => controls.private));
      }),
    recordExposure: () =>
      Effect.suspend(() => {
        if (!controls.private || !controls.fence) return failure("ineligible");
        controls.exposures++;

        return Effect.void;
      }),
  });

  const layers = Layer.mergeAll(
    engineLayer({
      filename: join(root, "state.sqlite"),
      fakes: engineBoundaryFakes(),
      drivers: [driver],
    }),
    McpTokens.layer(join(root, "mcp.sqlite"))
  );

  const start = Effect.fnUntraced(function* (starter?: Starter) {
    const engine = yield* Engine;

    const dispatch = (command: Command) =>
      engine.dispatch(
        starter === undefined
          ? { commandId: cid(), deviceLabel: "test", command }
          : { commandId: cid(), deviceLabel: "test", command, starter }
      );

    yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
    const model = yield* EventStore.use((store) => store.model);
    const workspace = [...model.workspaces.values()][0]!;
    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId: SESSION,
        workspaceId: workspace.id,
        harness: "codex",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "Apply a local release convention",
        attachments: [],
      })
    );

    const record = (yield* waitFor(
      (m) => m.sessions.get(SESSION)?.session.state === "working"
    )).sessions.get(SESSION)!;

    const binding = McpBinding.cases.Plain.make({
      sessionId: SESSION,
      workspaceId: workspace.id,
      constellationId: CON,
    });

    const saved: Lesson = {
      id: LessonId.make("L-1"),
      revision: LessonRevision.make(2),
      title: "Release convention",
      body: OLD_TEXT,
      scope: LessonScope.cases.Workspace.make({ workspaceId: workspace.id }),
      sourceTurn: { sessionId: SESSION, turnId: record.turns[0]!.id },
      updatedBy: LessonAuthor.cases.User.make({}),
      protection: "user-protected",
      createdAt: Timestamp.make("2026-12-07T00:00:00.000Z"),
      updatedAt: Timestamp.make("2026-12-07T00:00:00.000Z"),
    };

    const receipts = new Map<RequestId, Lesson>();
    const reserved = new Set<RequestId>();

    const service = Layer.succeed(SharedMemory)({
      read: (actor, input) =>
        Effect.suspend(() => {
          controls.readCalls++;

          return actor.kind === "agent" &&
            actor.context.workspaceId === workspace.id &&
            input.id === saved.id
            ? Effect.succeed(saved)
            : failure("not-found");
        }),
      search: () =>
        Effect.sync(() => {
          const { body: _, ...summary } = saved;

          return { lessons: controls.empty ? [] : [summary], truncated: false };
        }),
      brief: () => Effect.succeed({ markdown: "" }),
      create: (_actor, { title, body, scope, requestId }, guard) =>
        guardedFakeWrite(
          guard,
          Effect.sync<LessonMutation<Lesson>>(() => {
            const receipt = requestId === undefined ? undefined : receipts.get(requestId);

            if (receipt !== undefined) return { kind: "applied", value: receipt };

            if (scope === "host")
              return {
                kind: "approval-required",
                change: {
                  kind: "create",
                  scope,
                  after: { title, body },
                  sourceTurn: saved.sourceTurn,
                },
              };

            const value = {
              ...saved,
              id: LessonId.make("L-2"),
              revision: LessonRevision.make(1),
              title,
              body,
            };

            if (requestId !== undefined) receipts.set(requestId, value);
            controls.applied++;

            return { kind: "applied", value };
          })
        ),
      revise: (_actor, { requestId, title, body }, guard) =>
        guardedFakeWrite(
          guard,
          Effect.suspend<LessonMutation<Lesson>, SharedMemoryError, never>(() => {
            const receipt = requestId === undefined ? undefined : receipts.get(requestId);

            if (receipt !== undefined)
              return Effect.succeed({ kind: "applied" as const, value: receipt });

            if (controls.rejectRevision || (requestId !== undefined && reserved.has(requestId)))
              return failure("conflict");

            if (requestId !== undefined) reserved.add(requestId);

            return Effect.succeed({
              kind: "approval-required" as const,
              change: { kind: "revise", before: saved, after: { title, body } } as const,
            });
          })
        ),
      forget: (_actor, _input, guard) =>
        guardedFakeWrite(
          guard,
          Effect.succeed({ kind: "approval-required", change: { kind: "forget", before: saved } })
        ),
      applyApproved: (_actor, change: MemoryApprovalChange, id, guard) =>
        guardedFakeWrite(
          guard,
          Effect.suspend(() => {
            if (controls.rejectRevision) return failure("conflict");
            const value = { ...saved, revision: LessonRevision.make(3) };

            if (id !== undefined) receipts.set(id, value);
            controls.applied++;

            return Effect.succeed(
              change.kind === "forget" ? { id: value.id, revision: value.revision } : value
            );
          })
        ),
    });

    const local = sharedMemoryEligibilityLayerAt(() => settingsPath).pipe(Layer.provide(privacy));
    const commands = fakeCommands().commands;

    const waitAtWrite =
      (guard: MemoryWriteGuard): MemoryWriteGuard =>
      (write) =>
        guard((verify) => {
          const pause = controls.pauseWrite;
          controls.pauseWrite = Effect.void;

          return pause.pipe(Effect.andThen(write(verify)));
        });

    const real = Layer.effect(
      SharedMemory,
      Effect.map(SharedMemory, (memory): SharedMemory["Service"] => ({
        ...memory,
        create: (actor, input, guard) => memory.create(actor, input, waitAtWrite(guard)),
        applyApproved: (actor, change, id, guard) =>
          memory.applyApproved(actor, change, id, waitAtWrite(guard)),
      }))
    ).pipe(Layer.provide(sharedMemoryLayer(root)));

    const services = yield* Layer.build(Layer.mergeAll(local, realStore ? real : service));
    const { origin } = yield* mcpHttp(commands).pipe(Effect.provide(services));

    const tokens = yield* McpTokens;

    const memory = yield* Effect.provide(SharedMemory, services);

    return { origin, binding, tokens, dispatch, commands, memory, session: record.session };
  });

  const run = async <A, E>(
    effect: Effect.Effect<A, E, Engine | EventStore | McpTokens | Scope.Scope>
  ) => {
    try {
      return await Effect.runPromise(Effect.scoped(effect.pipe(Effect.provide(layers))));
    } finally {
      removeTempDir(root);
    }
  };

  return {
    controls,
    run,
    start,
    ask,
    enable: (enabled: boolean) => settings.set(SHARED_MEMORY_ENABLED_KEY, enabled),
  };
};

const connect = Effect.fnUntraced(function* (
  fixture: { origin: string; tokens: McpTokens["Service"] },
  binding: McpBinding,
  existingToken?: string
) {
  const token = existingToken ?? (yield* fixture.tokens.issue(binding));

  const client = yield* Effect.acquireRelease(
    Effect.sync(() => new Client({ name: "memory-test", version: "1" })),
    (client) => Effect.promise(() => client.close())
  );

  yield* Effect.promise(() =>
    client.connect(
      // SAFETY: the SDK's optional sessionId differs only under exactOptionalPropertyTypes.
      new StreamableHTTPClientTransport(new URL(`${fixture.origin}/mcp/${token}`)) as Transport
    )
  );

  return client;
});

const pendingRequest = Effect.map(
  waitFor((m) => (m.sessions.get(SESSION)?.pending.size ?? 0) > 0),
  (model) => Option.getOrThrow(Option.fromIterable(model.sessions.get(SESSION)!.pending.values()))
);

const names = new Set(["recall", "remember", "forget"]);

const revise = {
  id: "L-1",
  expectedRevision: 2,
  title: "Updated release convention",
  body: "One release checklist",
  requestId: "revise-release",
};

const host = {
  title: "Host-wide preference",
  body: "Use one format",
  scope: "host",
  requestId: "host-preference",
};

const catalog = async (client: Effect.Success<ReturnType<typeof connect>>) =>
  (await client.listTools()).tools.filter((tool) => names.has(tool.name));

test("memory catalog is opt-in and cached calls fail closed; only nonempty recall fences", async () => {
  const f = fixture();
  await f.run(
    Effect.gen(function* () {
      const server = yield* f.start();
      const client = yield* connect(server, server.binding);
      expect(yield* Effect.promise(() => catalog(client))).toEqual([]);
      f.enable(true);
      const listed = yield* Effect.promise(() => catalog(client));
      expect(
        listed.map((tool) => [
          tool.name,
          tool.annotations?.readOnlyHint,
          tool.annotations?.openWorldHint,
        ])
      ).toEqual([
        ["recall", false, false],
        ["remember", undefined, false],
        ["forget", undefined, false],
      ]);
      expect(JSON.stringify(listed)).not.toContain(OLD_TEXT);

      const inspector = yield* connect(
        server,
        McpBinding.cases.Inspector.make({
          sessionId: SESSION,
          constellationId: server.binding.constellationId,
          attemptId: AttemptId.make("inspection"),
          inspectionId: "review",
        })
      );

      expect(yield* Effect.promise(() => catalog(inspector))).toEqual([]);

      const recall = (args: Schema.JsonObject = {}) =>
        Effect.promise(() => client.callTool({ name: "recall", arguments: args }));

      expect((yield* recall({ id: "L-1", workspaceId: "other" })).isError).toBe(true);
      expect((yield* recall({ limit: 21 })).isError).toBe(true);
      expect(f.controls.exposures).toBe(0);

      f.controls.empty = true;
      expect(JSON.stringify(yield* recall())).toContain("No saved lessons");
      expect(f.controls.exposures).toBe(0);
      f.controls.fence = false;
      const refused = yield* recall({ id: "L-1" });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused)).not.toContain(OLD_TEXT);
      f.controls.fence = true;
      expect(JSON.stringify(yield* recall({ id: "L-1" }))).toContain(OLD_TEXT);
      expect(f.controls.exposures).toBe(1);

      const attachment = yield* attachConstellation(server.binding, server.origin, server.commands);
      const cachedRecall = attachment.tools.find((tool) => tool.name === "recall")!;
      f.enable(false);
      expect((yield* Effect.promise(() => cachedRecall.call({ id: "L-1" }))).isError).toBe(true);
      expect((yield* recall({ id: "L-1" })).isError).toBe(true);
      expect(f.controls.readCalls).toBe(2);
    })
  );
});

test("committed Worker rejection closes memory and refuses a waiting write before token revocation", async () => {
  const f = fixture(false, true);
  f.enable(true);
  await f.run(
    Effect.gen(function* () {
      const server = yield* f.start();
      const store = yield* EventStore;
      const attempt = draft(A, "current-memory-attempt", SESSION);
      const constellationId = server.binding.constellationId;

      const binding = McpBinding.cases.Worker.make({
        sessionId: SESSION,
        constellationId,
        attemptId: attempt.id,
      });

      const commit = (event: DomainEvent) =>
        store.commit({ commandId: null, decide: () => Effect.succeed([event]) });

      yield* commit(
        DomainEvent.cases.ConstellationStarted.make({
          constellationId,
          revision: 0,
          constellation: new Constellation({
            id: constellationId,
            hostId: HOST,
            workspaceId: server.binding.workspaceId,
            leadSessionId: LEAD,
            name: "Worker memory",
            state: "running",
            revision: 0,
            settings: ConstellationSettings.make({}),
            tasks: [],
            attempts: [attempt],
            pendingNotifications: [],
            createdAt: AT,
            updatedAt: AT,
          }),
        })
      );
      const token = yield* server.tokens.issue(binding);
      const client = yield* connect(server, binding, token);
      expect((yield* Effect.promise(() => catalog(client))).map((tool) => tool.name)).toContain(
        "recall"
      );
      const waiting = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      f.controls.pauseWrite = Deferred.succeed(waiting, undefined).pipe(
        Effect.andThen(Deferred.await(release))
      );

      const write = yield* Effect.promise(() =>
        client.callTool({
          name: "remember",
          arguments: { title: "Worker note", body: "Synthetic lesson" },
        })
      ).pipe(Effect.forkScoped);

      yield* Deferred.await(waiting);
      yield* commit(
        DomainEvent.cases.AttemptRejected.make({
          constellationId,
          revision: 1,
          attemptId: attempt.id,
          attemptRevision: 1,
          reason: "Declined",
          by: "lead",
        })
      );

      yield* Deferred.succeed(release, undefined);
      expect((yield* Fiber.join(write)).isError).toBe(true);
      expect(
        yield* server.memory.search(
          { kind: "user", view: { workspaceId: server.binding.workspaceId } },
          {}
        )
      ).toEqual({ lessons: [], truncated: false });

      // No Constellation subscriber runs in this fixture: its old token row is still live.
      expect(yield* server.tokens.authenticate(token)).toEqual(binding);
      expect(yield* Effect.promise(() => catalog(client))).toEqual([]);

      const result = yield* Effect.promise(() =>
        client.callTool({ name: "recall", arguments: { id: "L-1" } })
      );

      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain("Synthetic lesson");
    })
  );
});

test("a session started by a Remote Agent gets no memory even with an otherwise valid local binding", async () => {
  const f = fixture();
  f.enable(true);
  await f.run(
    Effect.gen(function* () {
      const server = yield* f.start(
        Starter.cases.RemoteAgent.make({ clientId: "gateway", name: "Remote" })
      );

      const client = yield* connect(server, server.binding);
      expect(yield* Effect.promise(() => catalog(client))).toEqual([]);
      expect(
        (yield* Effect.promise(() => client.callTool({ name: "recall", arguments: {} }))).isError
      ).toBe(true);
    })
  );
});

test("local MCP creation and exact owner Approval return narrow receipts and coalesce retries", async () => {
  const f = fixture();
  f.enable(true);
  await f.run(
    Effect.gen(function* () {
      const server = yield* f.start();
      const client = yield* connect(server, server.binding);

      const call = (args: Schema.JsonObject) =>
        Effect.promise(() => client.callTool({ name: "remember", arguments: args }));

      const forged = yield* call({ ...host, approved: true });
      expect(forged.isError).toBe(true);
      expect(f.controls.applied).toBe(0);
      const ordinary = { title: "Workspace note", body: "Local", requestId: "workspace-note" };
      expect(JSON.stringify(yield* call(ordinary))).toContain("Saved L-2");
      expect(JSON.stringify(yield* call(ordinary))).toContain("Saved L-2");
      expect(f.controls.applied).toBe(1);
      expect(f.controls.exposures).toBe(0);

      const first = yield* call(host).pipe(Effect.forkScoped);
      const pending = yield* pendingRequest;
      const retry = yield* call(host).pipe(Effect.forkScoped);
      expect(pending.detail).toBeNull();
      expect(pending.questions[0]?.question).toContain(host.body);
      expect(pending.questions[0]?.question).toContain("all workspaces on this host");
      expect(Result.isFailure(yield* Effect.result(f.ask(pending.id, "unenrolled")))).toBe(true);
      expect(Result.isFailure(yield* Effect.result(f.ask(pending.id, "agent")))).toBe(true);
      expect(Result.isFailure(yield* Effect.result(f.ask(pending.id, "teammate")))).toBe(true);
      f.controls.owner = false;
      expect(Result.isFailure(yield* Effect.result(f.ask(pending.id, "owner")))).toBe(true);
      f.controls.owner = true;
      yield* f.ask(pending.id, "owner");

      for (const attempt of [first, retry]) {
        const result = yield* Fiber.join(attempt);
        expect(result.isError).not.toBe(true);
        expect(JSON.stringify(result)).not.toContain(host.body);
      }

      expect(f.controls.applied).toBe(2);
      expect(f.controls.exposures).toBe(0);
    })
  );
});

for (const change of [
  "stale",
  "revoked",
  "stopped",
  "ineligible",
  "owner-revoked",
  "rebound",
] as const) {
  test(`a protected change discloses no saved text in its result and fails when ${change}`, async () => {
    const f = fixture();
    f.enable(true);
    await f.run(
      Effect.gen(function* () {
        const server = yield* f.start();
        const client = yield* connect(server, server.binding);

        const arguments_ =
          change === "stopped"
            ? { id: revise.id, expectedRevision: revise.expectedRevision }
            : revise;

        const name = change === "stopped" ? "forget" : "remember";

        const call = yield* Effect.promise(() =>
          client.callTool({ name, arguments: arguments_ })
        ).pipe(Effect.forkScoped);

        const pending = yield* pendingRequest;
        expect(pending.title).not.toContain(OLD_TEXT);
        expect(pending.detail).toBeNull();
        expect(pending.questions[0]?.question).toContain(OLD_TEXT);
        expect(f.controls.exposures).toBe(1);

        const context = { hostId: "h", hostName: "Test Host", now: 1 };

        const plan = [snapshot(server.session), synchronized()].reduce(
          (state, item) => planItem(state, item, context).state,
          emptyPlan
        );

        const push = planItem(
          plan,
          event(DomainEvent.cases.ApprovalRequested.make({ request: pending })),
          context
        ).send;

        expect(push).toHaveLength(1);
        expect(JSON.stringify(push)).not.toContain(OLD_TEXT);

        if (change === "stale") f.controls.rejectRevision = true;

        if (change === "ineligible") f.controls.private = false;

        if (change === "owner-revoked") f.controls.ownerChecks = 1;

        if (change === "revoked") yield* server.tokens.revokeSession(SESSION);

        if (change === "rebound")
          yield* server.tokens.advanceLeads(SESSION, server.binding.constellationId);

        if (change === "stopped") {
          yield* server.dispatch(Command.cases.Interrupt.make({ sessionId: SESSION }));
          expect(Result.isFailure(yield* Effect.result(f.ask(pending.id, "owner")))).toBe(true);

          const late = yield* Effect.promise(() =>
            client.callTool({
              name: "remember",
              arguments: { title: "Too late", body: "Do not save" },
            })
          );

          expect(late.isError).toBe(true);
        } else yield* f.ask(pending.id, "owner");

        const result = yield* Fiber.join(call);
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result)).not.toContain(OLD_TEXT);
        expect(f.controls.applied).toBe(0);
      })
    );
  });
}

test("Stop followed by Continue does not restore the same Turn's prior Approval", async () => {
  const f = fixture(true);
  f.enable(true);
  await f.run(
    Effect.gen(function* () {
      const server = yield* f.start();
      const client = yield* connect(server, server.binding);

      const request = yield* Effect.promise(() =>
        client.callTool({ name: "remember", arguments: revise })
      ).pipe(Effect.forkScoped);

      const approval = yield* pendingRequest;
      const checking = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();

      f.controls.pausePrivacy = Deferred.succeed(checking, undefined).pipe(
        Effect.andThen(Deferred.await(resume))
      );
      yield* f.ask(approval.id, "owner");
      yield* Deferred.await(checking);
      yield* server.dispatch(Command.cases.Interrupt.make({ sessionId: SESSION }));
      yield* waitFor((model) => model.sessions.get(SESSION)?.turns[0]?.status === "interrupted");
      yield* server.dispatch(Command.cases.Continue.make({ sessionId: SESSION }));
      yield* waitFor((model) => model.sessions.get(SESSION)?.session.state === "working");
      yield* Deferred.succeed(resume, undefined);

      expect((yield* Fiber.join(request)).isError).toBe(true);
      expect(f.controls.applied).toBe(0);
    })
  );
});

test("a failed fence or a declined Approval retires the call without releasing saved text", async () => {
  const f = fixture();
  f.enable(true);
  await f.run(
    Effect.gen(function* () {
      const server = yield* f.start();
      const client = yield* connect(server, server.binding);

      const call = (requestId: string) =>
        Effect.promise(() =>
          client.callTool({
            name: "remember",
            arguments: { ...revise, requestId },
          })
        );

      f.controls.fence = false;
      const refused = yield* call("fence-refusal");

      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused)).not.toContain(OLD_TEXT);
      f.controls.fence = true;
      expect((yield* call("fence-refusal")).isError).toBe(true);
      const fiber = yield* call("fresh-user-direction").pipe(Effect.forkScoped);
      const approval = yield* pendingRequest;

      yield* f.ask(approval.id, "owner", "Leave unchanged");
      expect((yield* Fiber.join(fiber)).isError).toBe(true);
      expect((yield* call("fresh-user-direction")).isError).toBe(true);
      expect(f.controls.applied).toBe(0);
    })
  );
});

for (const revocation of ["stop", "binding", "opt-out", "owner", "stop-and-continue"] as const) {
  test(`a real lesson write waiting at SQLite refuses ${revocation}`, async () => {
    const f = fixture(true, true);
    f.enable(true);

    await f.run(
      Effect.gen(function* () {
        const server = yield* f.start();
        const token = yield* server.tokens.issue(server.binding);
        const client = yield* connect(server, server.binding, token);
        const waiting = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();

        const pause = Deferred.succeed(waiting, undefined).pipe(
          Effect.andThen(Deferred.await(release))
        );

        const protectedWrite = revocation === "owner" || revocation === "stop-and-continue";
        const args = protectedWrite ? host : { ...host, scope: "workspace" };

        if (!protectedWrite) f.controls.pauseWrite = pause;

        const call = yield* Effect.promise(() =>
          client.callTool({ name: "remember", arguments: args })
        ).pipe(Effect.forkScoped);

        if (protectedWrite) {
          const approval = yield* pendingRequest;
          f.controls.pauseWrite = pause;
          yield* f.ask(approval.id, "owner");
        }

        yield* Deferred.await(waiting);

        switch (revocation) {
          case "owner":
            f.controls.owner = false;

            break;
          case "binding":
            yield* server.tokens.revokeSession(SESSION);

            break;
          case "opt-out":
            f.enable(false);

            break;
          case "stop":
          case "stop-and-continue":
            yield* server.dispatch(Command.cases.Interrupt.make({ sessionId: SESSION }));
            yield* waitFor(
              (model) => model.sessions.get(SESSION)?.turns[0]?.status === "interrupted"
            );

            if (revocation === "stop-and-continue") {
              yield* server.dispatch(Command.cases.Continue.make({ sessionId: SESSION }));
              yield* waitFor((model) => model.sessions.get(SESSION)?.session.state === "working");
            }

            break;
        }

        yield* Deferred.succeed(release, undefined);

        expect((yield* Fiber.join(call)).isError).toBe(true);
        expect(
          yield* server.memory.search(
            { kind: "user", view: { workspaceId: server.binding.workspaceId } },
            {}
          )
        ).toEqual({
          lessons: [],
          truncated: false,
        });
      })
    );
  });
}
