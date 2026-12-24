import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  Actor,
  ApprovalDecision,
  Command,
  ConstellationId,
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
import { Effect, Layer, type Scope } from "effect";
import { Rpc } from "effect/rpc";
import { Engine } from "../../engine/Engine.ts";
import { dispatchForClient } from "../../engine/rpc.ts";
import { cid, engineLayer, fakeRepo, waitForModel } from "../../engine/testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { hostSettings } from "../../settings/index.ts";
import { isMemoryDecision } from "../../sharedMemory/decisionAuthority.ts";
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
import { attachMemoryFromContext } from "./memory.ts";

export const SESSION = SessionId.make("memory-http-test");

export const OLD_TEXT = "private saved release convention";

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

export const memoryFixture = (
  engine: (filename: string) => ReturnType<typeof engineLayer>,
  realStore: boolean
) => {
  const root = newTempDir("pl-m-memory-", { short: true });
  const settingsPath = join(root, "host-settings.json");
  const settings = hostSettings(settingsPath);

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
    pauseCommit: Effect.void,
    onRetryJoin: () => {},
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

  const privacy = Layer.effect(
    MemorySessionPrivacy,
    Effect.map(EventStore, ({ memoryPrivacy }) => ({
      serialize: realStore ? memoryPrivacy.serialize : (effect) => effect,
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
    }))
  );

  const layers = Layer.mergeAll(
    engine(join(root, "state.sqlite")),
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

    const record = (yield* waitForModel(
      (m) => m.sessions.get(SESSION)?.turns.some((turn) => turn.status === "working") === true,
      "the Memory Session's first working Turn"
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
        Effect.suspend(() => {
          const pauseWrite = controls.pauseWrite;
          const pauseCommit = controls.pauseCommit;
          controls.pauseWrite = Effect.void;
          controls.pauseCommit = Effect.void;

          return pauseWrite.pipe(
            Effect.andThen(guard((verify) => pauseCommit.pipe(Effect.andThen(write(verify)))))
          );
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

    const rebuildMemoryCatalog = attachMemoryFromContext(commands, () =>
      controls.onRetryJoin()
    ).pipe(Effect.provide(services));

    yield* rebuildMemoryCatalog;

    return {
      origin,
      binding,
      tokens,
      dispatch,
      commands,
      memory,
      rebuildMemoryCatalog,
      session: record.session,
    };
  });

  const run = async <A, E>(
    effect: Effect.Effect<A, E, Engine | EventStore | McpTokens | Scope.Scope>
  ) => {
    try {
      return await Effect.runPromise(
        Effect.scoped(effect.pipe(Effect.provide(layers), Effect.timeout("25 seconds")))
      );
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
    settingsPath,
  };
};

export const connect = Effect.fnUntraced(function* (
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

const isMemoryApproval = (request: { readonly id: RequestId }) => isMemoryDecision(request.id);

export const pendingRequest = Effect.map(
  waitForModel(
    (m) => [...(m.sessions.get(SESSION)?.pending.values() ?? [])].some(isMemoryApproval),
    "the Memory Session's shared memory Approval"
  ),
  (model) => [...model.sessions.get(SESSION)!.pending.values()].find(isMemoryApproval)!
);
