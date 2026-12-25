import { expect, test as bunTest } from "bun:test";
import { writeFileSync } from "node:fs";
import {
  AttemptId,
  DomainEvent,
  Command,
  Constellation,
  ConstellationSettings,
  LessonId,
  LessonRevision,
  SHARED_MEMORY_ENABLED_KEY,
  SHARED_MEMORY_OUTCOME_META,
  Starter,
} from "@polaris/protocol";
import { Deferred, Effect, Fiber, Result, type Schema } from "effect";
import { A, AT, HOST, LEAD, draft } from "../../engine/constellation.testing.ts";
import { confirms } from "../../engine/Engine.interrupt.testing.ts";
import { engineLayer, makeFakeDriver, makeFakes, waitForModel } from "../../engine/testing.ts";
import { attachConstellation } from "../../harness/constellation/attachment.ts";
import { emptyPlan, planItem } from "../../push/plan.ts";
import { event, snapshot, synchronized } from "../../push/push.testing.ts";
import { registerLiveRedaction } from "../../secrets/liveRedaction.ts";
import { sessionRedaction } from "../../secrets/sessionRedaction.ts";
import { EventStore } from "../../store/EventStore.ts";
import { McpBinding } from "../binding.ts";
import { connect, memoryFixture, OLD_TEXT, pendingRequest, SESSION } from "./memory.testing.ts";

const fixture = (confirmStop = false, realStore = false) => {
  const driver = makeFakeDriver("codex", {
    onInterrupt: (harness) => (confirmStop ? confirms(harness) : []),
  });

  return memoryFixture(
    (filename) => engineLayer({ filename, fakes: makeFakes(), drivers: [driver] }),
    realStore
  );
};

const test = (name: string, run: () => Promise<void>) => bunTest(name, run, 35_000);

const interrupted = waitForModel(
  (m) => m.sessions.get(SESSION)?.turns[0]?.status === "interrupted",
  "the first Memory Turn is interrupted"
);

const continued = waitForModel(
  (m) => m.sessions.get(SESSION)?.turns[0]?.status === "working",
  "the same Memory Turn is working again"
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
      const empty = yield* recall();
      expect(JSON.stringify(empty)).toContain("No saved lessons");
      expect(empty._meta?.[SHARED_MEMORY_OUTCOME_META]).toEqual({ operation: "recall", count: 0 });
      expect(f.controls.exposures).toBe(0);
      f.controls.fence = false;
      const refused = yield* recall({ id: "L-1" });
      expect(refused.isError).toBe(true);
      expect(refused._meta?.[SHARED_MEMORY_OUTCOME_META]).toBeUndefined();
      expect(JSON.stringify(refused)).not.toContain(OLD_TEXT);
      f.controls.fence = true;
      const found = yield* recall({ id: "L-1" });
      expect(JSON.stringify(found)).toContain(OLD_TEXT);
      expect(found._meta?.[SHARED_MEMORY_OUTCOME_META]).toEqual({ operation: "recall", count: 1 });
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
      const saved = yield* call(ordinary);
      const repeated = yield* call(ordinary);
      expect(JSON.stringify(saved.content)).toContain("Saved L-2");
      expect(saved._meta?.[SHARED_MEMORY_OUTCOME_META]).toEqual({ operation: "write", count: 1 });
      expect(repeated.content).toEqual(saved.content);
      expect(repeated._meta?.[SHARED_MEMORY_OUTCOME_META]).toBeUndefined();
      expect(f.controls.applied).toBe(1);
      expect(f.controls.exposures).toBe(0);

      const first = yield* call(host).pipe(Effect.forkScoped);
      const pending = yield* pendingRequest;
      const retryJoined = yield* Deferred.make<void>();
      f.controls.onRetryJoin = () => void Deferred.doneUnsafe(retryJoined, Effect.void);
      const retry = yield* call(host).pipe(Effect.forkScoped);
      yield* Deferred.await(retryJoined);
      const current = yield* EventStore.use((store) => store.model);
      expect([...current.sessions.get(SESSION)!.pending.keys()]).toEqual([pending.id]);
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

      const approved = yield* Fiber.join(first);
      const joined = yield* Fiber.join(retry);
      expect(approved.isError).not.toBe(true);
      expect(JSON.stringify(approved)).not.toContain(host.body);
      expect(approved._meta?.[SHARED_MEMORY_OUTCOME_META]).toEqual({
        operation: "write",
        count: 1,
      });
      expect(joined.content).toEqual(approved.content);
      expect(joined._meta?.[SHARED_MEMORY_OUTCOME_META]).toBeUndefined();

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
      yield* interrupted;
      yield* server.dispatch(Command.cases.Continue.make({ sessionId: SESSION }));
      yield* continued;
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

test("one unresolved lesson Approval occupies the source turn through denial", async () => {
  const f = fixture(false, true);
  f.enable(true);

  await f.run(
    Effect.gen(function* () {
      const server = yield* f.start();
      const client = yield* connect(server, server.binding);

      const call = (requestId: string) =>
        Effect.promise(() =>
          client.callTool({ name: "remember", arguments: { ...host, requestId } })
        );

      const first = yield* call("initial-review").pipe(Effect.forkScoped);
      const approval = yield* pendingRequest;
      const overlapping = yield* call("overlapping-review");
      expect(overlapping.isError).toBe(true);
      expect(JSON.stringify(overlapping)).toContain("E-MEMORY-STALE");
      const atAdmission = yield* EventStore.use((store) => store.model);
      expect([...atAdmission.sessions.get(SESSION)!.pending.keys()]).toEqual([approval.id]);
      yield* f.ask(approval.id, "owner", "Leave unchanged");
      expect((yield* Fiber.join(first)).isError).toBe(true);
      const afterDenial = yield* call("another-review");
      expect(afterDenial.isError).toBe(true);
      expect(JSON.stringify(afterDenial)).toContain("E-MEMORY-STALE");
      expect(yield* server.memory.brief({ kind: "user", view: { workspaceId: null } })).toEqual({
        markdown: "",
      });
    })
  );
});

test("SQLite recalls and applies write, update and forget, but a durable retry is not new activity", async () => {
  const f = fixture(false, true);
  f.enable(true);

  await f.run(
    Effect.gen(function* () {
      const server = yield* f.start();
      const client = yield* connect(server, server.binding);

      const call = (name: string, args: Schema.JsonObject) =>
        Effect.promise(() => client.callTool({ name, arguments: args }));

      const first = yield* call("remember", { title: "Synthetic first", body: "One" });
      const second = yield* call("remember", { title: "Synthetic second", body: "Two" });
      expect(first.content).toEqual([{ type: "text", text: "Saved L-1 (revision 1)." }]);
      expect(second._meta?.[SHARED_MEMORY_OUTCOME_META]).toEqual({ operation: "write", count: 1 });
      const search = yield* call("recall", { limit: 10 });
      expect(search._meta?.[SHARED_MEMORY_OUTCOME_META]).toEqual({ operation: "recall", count: 2 });

      const updated = yield* call("remember", { ...revise, expectedRevision: 1 });
      expect(updated._meta?.[SHARED_MEMORY_OUTCOME_META]).toEqual({
        operation: "update",
        count: 1,
      });
      const forget = { id: "L-1", expectedRevision: 2, requestId: "forget-synthetic" };
      const forgotten = yield* call("forget", forget);
      expect(forgotten._meta?.[SHARED_MEMORY_OUTCOME_META]).toEqual({
        operation: "forget",
        count: 1,
      });

      yield* server.rebuildMemoryCatalog;
      const retry = yield* call("forget", forget);
      expect(retry.content).toEqual(forgotten.content);
      expect(retry._meta?.[SHARED_MEMORY_OUTCOME_META]).toBeUndefined();
      expect((yield* call("recall", { id: "L-1" })).isError).toBe(true);
    })
  );
});

test("V-55: a refusal that reveals a saved lesson fences the session first, and says nothing if it can't", async () => {
  const f = fixture(false, true);
  f.enable(true);

  await f.run(
    Effect.gen(function* () {
      const server = yield* f.start();
      const client = yield* connect(server, server.binding);

      const refused = (name: string, args: Schema.JsonObject) =>
        Effect.promise(() => client.callTool({ name, arguments: args })).pipe(
          Effect.map((result) => ({
            code: /E-[A-Z-]+/.exec(JSON.stringify(result))?.[0],
            exposures: f.controls.exposures,
          }))
        );

      const mine = { title: "Release convention", body: "One" };
      yield* Effect.promise(() => client.callTool({ name: "remember", arguments: mine }));

      // An id nobody saved tells no more than an empty recall, which doesn't fence either.
      expect(yield* refused("forget", { id: "L-9", expectedRevision: 1 })).toEqual({
        code: "E-MEMORY-NOT-FOUND",
        exposures: 0,
      });
      expect(yield* refused("forget", { id: "L-1", expectedRevision: 7 })).toEqual({
        code: "E-MEMORY-STALE",
        exposures: 1,
      });

      // The owner forgets it: only its fingerprint is left, and it still answers a guessed title.
      yield* server.memory.forget(
        { kind: "user" },
        { id: LessonId.make("L-1"), expectedRevision: LessonRevision.make(1) },
        (write) => write(() => {})
      );
      expect(yield* refused("remember", { title: mine.title, body: "Guess" })).toEqual({
        code: "E-MEMORY-PROTECTED",
        exposures: 2,
      });

      f.controls.fence = false;
      expect(yield* refused("remember", { title: mine.title, body: "Again" })).toEqual({
        code: "E-MEMORY-INELIGIBLE",
        exposures: 2,
      });
    })
  );
});

for (const [tool, change] of [
  ["remember", { title: "Release convention", body: "Two" }],
  ["forget", {}],
] as const) {
  test(`V-568: ${tool} on a saved lesson fences the session before it applies or answers a retry`, async () => {
    const f = fixture(false, true);
    f.enable(true);

    await f.run(
      Effect.gen(function* () {
        const server = yield* f.start();
        const client = yield* connect(server, server.binding);

        const call = (name: string, args: Schema.JsonObject) =>
          Effect.promise(() => client.callTool({ name, arguments: args }));

        yield* call("remember", { title: "Release convention", body: "One" });
        expect(f.controls.exposures).toBe(0);

        const reader = {
          kind: "user",
          view: { workspaceId: server.binding.workspaceId },
        } as const;

        const args = { id: "L-1", expectedRevision: 1, requestId: "change", ...change };

        f.controls.fence = false;
        const refused = JSON.stringify(yield* call(tool, args));
        expect(refused).toContain("E-MEMORY-INELIGIBLE");
        expect(refused).not.toContain("L-1");
        expect(yield* server.memory.read(reader, { id: LessonId.make("L-1") })).toMatchObject({
          revision: 1,
          body: "One",
        });

        f.controls.fence = true;
        const applied = yield* call(tool, args);
        expect(JSON.stringify(applied)).toContain("L-1 (revision 2)");
        expect(f.controls.exposures).toBe(1);

        // Only the store remembers the request now.
        yield* server.rebuildMemoryCatalog;
        f.controls.fence = false;
        expect(JSON.stringify(yield* call(tool, args))).toContain("E-MEMORY-INELIGIBLE");
        f.controls.fence = true;
        expect((yield* call(tool, args)).content).toEqual(applied.content);
        expect(f.controls.exposures).toBe(2);
      })
    );
  });
}

test("V-58: turning the pilot off in the settings file itself stops agents at once", async () => {
  const f = fixture(false, true);
  f.enable(true);

  await f.run(
    Effect.gen(function* () {
      const server = yield* f.start();
      const client = yield* connect(server, server.binding);

      const save = (title: string) =>
        Effect.promise(() =>
          client.callTool({ name: "remember", arguments: { title, body: title } })
        );

      expect((yield* save("Before")).isError).not.toBe(true);
      writeFileSync(
        f.settingsPath,
        JSON.stringify({ values: { [SHARED_MEMORY_ENABLED_KEY]: false }, legacy: {} })
      );
      expect((yield* save("After")).isError).toBe(true);
      expect(yield* Effect.promise(() => catalog(client))).toEqual([]);
    })
  );
});

test("V-276: a lesson holding a live secret is refused, also one that goes live while its Approval is open", async () => {
  const f = fixture(false, true);
  f.enable(true);
  const secret = 'pw-7Hq2"xLmT9vB4';
  let live = true;

  await f.run(
    Effect.gen(function* () {
      yield* registerLiveRedaction(() => (live ? sessionRedaction([secret]) : null));
      const server = yield* f.start();
      const client = yield* connect(server, server.binding);

      const save = (args: Schema.JsonObject) =>
        Effect.promise(() => client.callTool({ name: "remember", arguments: args })).pipe(
          Effect.map((result) => JSON.stringify(result))
        );

      for (const args of [
        { title: "Deploy", body: `Use ${secret}` },
        { title: secret, body: "Deploy" },
        { ...host, body: `Use ${secret}` },
      ]) {
        const refused = yield* save(args);
        expect(refused).toContain("E-MEMORY-SECRET");
        expect(refused).not.toContain("pw-7Hq2");
      }

      live = false;
      const write = yield* save({ ...host, body: `Use ${secret}` }).pipe(Effect.forkScoped);
      const approval = yield* pendingRequest;
      live = true;
      yield* f.ask(approval.id, "owner");
      expect(yield* Fiber.join(write)).toContain("E-MEMORY-INELIGIBLE");

      const { lessons } = yield* server.memory.search(
        { kind: "user", view: { workspaceId: server.binding.workspaceId } },
        {}
      );

      expect(lessons).toEqual([]);
    })
  );
});

test("a waiting, exactly approved Host draft survives an unrelated committed update", async () => {
  const f = fixture(false, true);
  f.enable(true);

  await f.run(
    Effect.gen(function* () {
      const server = yield* f.start();
      const client = yield* connect(server, server.binding);
      const call = Effect.promise(() => client.callTool({ name: "remember", arguments: host }));
      const write = yield* call.pipe(Effect.forkScoped);
      const approval = yield* pendingRequest;
      const waiting = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      f.controls.pauseWrite = Deferred.succeed(waiting, undefined).pipe(
        Effect.andThen(Deferred.await(release))
      );
      yield* f.ask(approval.id, "owner");
      yield* Deferred.await(waiting);
      yield* server.dispatch(
        Command.cases.RenameSession.make({ sessionId: SESSION, title: "Updated session name" })
      );
      yield* Deferred.succeed(release, undefined);

      const result = yield* Fiber.join(write);
      expect(JSON.stringify(result)).toContain("Saved L-1 (revision 1)");
      const repeated = yield* call;
      expect(repeated.content).toEqual(result.content);
      expect(repeated._meta?.[SHARED_MEMORY_OUTCOME_META]).toBeUndefined();
      expect(
        yield* server.memory.read(
          { kind: "user", view: { workspaceId: null } },
          { id: LessonId.make("L-1") }
        )
      ).toMatchObject({
        title: host.title,
        body: host.body,
        sourceTurn: { sessionId: SESSION, turnId: approval.turnId },
      });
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

        if (revocation === "binding" || revocation === "opt-out") f.controls.pauseCommit = pause;

        if (revocation === "stop") f.controls.pauseWrite = pause;

        const call = yield* Effect.promise(() =>
          client.callTool({ name: "remember", arguments: args })
        ).pipe(Effect.forkScoped);

        if (protectedWrite) {
          const approval = yield* pendingRequest;

          if (revocation === "owner") f.controls.pauseCommit = pause;
          else f.controls.pauseWrite = pause;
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
            yield* interrupted;

            if (revocation === "stop-and-continue") {
              yield* server.dispatch(Command.cases.Continue.make({ sessionId: SESSION }));
              yield* continued;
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
