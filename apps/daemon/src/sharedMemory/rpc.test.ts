import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  LessonAuthor,
  LessonId,
  LessonRevision,
  LessonScope,
  RequestId,
  SessionId,
  SHARED_MEMORY_CAPABILITY,
  SHARED_MEMORY_ENABLED_KEY,
  SharedMemoryError,
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import { Context, Effect, Layer, Logger, Option, Redacted, Stream } from "effect";
import { scopedTempDir } from "../platform/tempDir.testing.ts";
import { settingsRpcHandlersAt } from "../settings/rpc.ts";
import { startServer } from "../transport/server.ts";
import {
  AGENT_KEY,
  type Connect,
  connectAt,
  DESKTOP_KEY,
  hello,
  outcome,
} from "../transport/userAccessServer.testing.ts";
import { sharedMemoryRpcHandlersAt } from "./rpc.ts";
import { type MemoryAgent, SharedMemory } from "./service.ts";
import { sharedMemoryLayer } from "./store/index.ts";

const temporary = scopedTempDir("pl-memory-rpc-", { short: true });

const view = { workspaceId: null };

const id = LessonId.make("L-1");

const target = { id, expectedRevision: LessonRevision.make(1) };

const revision = { ...target, title: "Fixture title", body: "synthetic-private-lesson-marker" };

type Client = Effect.Success<ReturnType<Connect>>["client"];

const calls = (client: Client) => ({
  search: outcome(client["memory.search"](view)),
  read: outcome(client["memory.read"]({ ...view, id })),
  preview: outcome(client["memory.preview"](view)),
  revise: outcome(client["memory.revise"](revision)),
  forget: outcome(client["memory.forget"](target)),
});

const unusable = () => Effect.die(new Error(revision.body));

const boundary = Layer.succeed(SharedMemory)({
  search: unusable,
  read: unusable,
  brief: () => Effect.succeed({ markdown: `# ${revision.title}\n\n${revision.body}` }),
  create: unusable,
  revise: ({ kind }) => Effect.die(new Error(`${kind}: ${revision.body}`)),
  forget: unusable,
  applyApproved: unusable,
});

const setup = Effect.fnUntraced(function* (
  memoryAt: (root: string) => Layer.Layer<SharedMemory> = () => boundary
) {
  const root = yield* temporary;
  const path = () => join(root, "host-settings.json");
  const memory = yield* Layer.build(memoryAt(root));

  const server = yield* startServer({
    root,
    socketPath: join(root, "d.sock"),
    lockPath: join(root, "d.lock"),
    capabilities: [SHARED_MEMORY_CAPABILITY],
    handlers: Layer.merge(
      sharedMemoryRpcHandlersAt(path).pipe(Layer.provide(Layer.succeedContext(memory))),
      settingsRpcHandlersAt(path)
    ),
  });

  const connect = () => Effect.map(connectAt(server.socketPath), ({ client }) => client);
  const owner = yield* connect();
  const handshake = yield* owner.hello(hello(DESKTOP_KEY));

  expect(handshake.userAccess).toBe(true);
  expect(handshake.capabilities).toContain(SHARED_MEMORY_CAPABILITY);

  return { connect, owner, memory: Context.get(memory, SharedMemory) };
});

const settingsWrite = (client: Client) =>
  client["settings.set"]({ key: SHARED_MEMORY_ENABLED_KEY, value: true });

const refusals = (kind: "NotGranted" | "UserAccessRequired") => ({
  search: `${kind}:memory.search`,
  read: `${kind}:memory.read`,
  preview: `${kind}:memory.preview`,
  revise: `${kind}:memory.revise`,
  forget: `${kind}:memory.forget`,
});

test("all five decoded memory calls refuse a socket-only Client and an Extension, even with delegated Grants", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { connect, owner } = yield* setup();
        expect(yield* Effect.all(calls(owner))).toEqual({
          search: "SharedMemoryError",
          read: "SharedMemoryError",
          preview: "SharedMemoryError",
          revise: "SharedMemoryError",
          forget: "SharedMemoryError",
        });
        expect(yield* Effect.flip(owner["memory.preview"](view))).toMatchObject({
          reason: "disabled",
        });
        const socketOnly = yield* connect();
        yield* socketOnly.hello(hello());
        expect(yield* Effect.all(calls(socketOnly))).toEqual(refusals("UserAccessRequired"));

        const pairing = yield* owner["extensions.pair"]({
          name: "fixture extension",
          grant: ["read", "settings", "approve"],
        });

        const extension = yield* connect();

        const response = yield* extension.hello({
          ...hello(DESKTOP_KEY),
          extensionToken: Redacted.make(pairing.token),
        });

        expect(response.userAccess).toBe(false);
        expect(yield* Effect.all(calls(extension))).toEqual(refusals("NotGranted"));
        expect(yield* outcome(settingsWrite(extension))).toBe("NotGranted:settings.set");
        expect((yield* owner["settings.get"]({ key: SHARED_MEMORY_ENABLED_KEY })).value).toBe(
          false
        );
        expect((yield* settingsWrite(owner)).value).toBe(true);
        expect(yield* owner["memory.preview"](view)).toEqual({
          markdown: `# ${revision.title}\n\n${revision.body}`,
        });
        yield* owner["settings.set"]({ key: SHARED_MEMORY_ENABLED_KEY, value: false });
        expect(yield* Effect.flip(owner["memory.preview"](view))).toMatchObject({
          reason: "disabled",
        });
      })
    )
  ));

test("a pending or revoked Desktop App cannot read or change memory on its open socket", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { connect, owner } = yield* setup();
        yield* settingsWrite(owner);
        const laptop = yield* connect();
        expect((yield* laptop.hello(hello(AGENT_KEY, "Laptop"))).userAccess).toBe(false);
        expect(yield* Effect.all(calls(laptop))).toEqual(refusals("UserAccessRequired"));
        const state = yield* owner["userAccess.watch"]().pipe(Stream.runHead);
        const pending = Option.getOrUndefined(state)?.requests[0];

        if (pending === undefined) return yield* Effect.die("missing enrolment request");
        yield* owner["userAccess.allow"]({ id: pending.id });
        expect(yield* outcome(laptop["memory.preview"](view))).toBe("ok");
        yield* owner["userAccess.revoke"]({ id: pending.id });
        expect(yield* Effect.all(calls(laptop))).toEqual(refusals("UserAccessRequired"));
        expect(yield* outcome(owner["memory.preview"](view))).toBe("ok");
      })
    )
  ));

test("owner RPC can still edit, forget and replay once the budget is spent", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { owner, memory } = yield* setup((root) =>
          sharedMemoryLayer(root, {
            guards: 2,
            requests: 2,
            workspaceGuards: 2,
            workspaceRequests: 2,
          })
        );

        yield* settingsWrite(owner);
        const sessionId = SessionId.make("lesson-session");
        const workspaceId = WorkspaceId.make("lesson-workspace");

        const agent: MemoryAgent = {
          kind: "agent",
          context: { sessionId, workspaceId, sourceTurn: { sessionId, turnId: TurnId.make("t1") } },
        };

        const saved = yield* memory.create(
          agent,
          { title: "Draft", body: "Retain the checklist.", requestId: RequestId.make("draft") },
          (write) => write(() => {})
        );

        if (saved.kind !== "applied") return yield* Effect.die("fixture lesson did not apply");
        const { id, revision } = saved.value;
        const content = { title: "Reviewed", body: "Use the new checklist." };

        const edited = yield* owner["memory.revise"]({
          id,
          expectedRevision: revision,
          ...content,
          requestId: RequestId.make("edit-draft"),
        });

        expect(yield* owner["memory.read"]({ workspaceId, id })).toMatchObject(content);

        const forget = {
          id,
          expectedRevision: edited.revision,
          requestId: RequestId.make("forget-draft"),
        };

        const receipt = yield* owner["memory.forget"](forget);
        expect(yield* owner["memory.forget"](forget)).toEqual(receipt);
        expect(yield* Effect.flip(owner["memory.read"]({ workspaceId, id }))).toMatchObject({
          reason: "not-found",
        });
      })
    )
  ));

test("owner edits and forgets use the same revision and provenance rules as agent recall", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { owner, memory } = yield* setup(sharedMemoryLayer);
        yield* settingsWrite(owner);

        const workspaceId = WorkspaceId.make("lesson-workspace");
        const sessionId = SessionId.make("lesson-session");
        const sourceTurn = { sessionId, turnId: TurnId.make("first-turn") };

        const agent: MemoryAgent = {
          kind: "agent",
          context: { sessionId, workspaceId, sourceTurn },
        };

        const original = { title: "Release process", body: "Use the old checklist." };
        const saved = yield* memory.create(agent, original, (write) => write(() => {}));

        if (saved.kind !== "applied") return yield* Effect.die("fixture lesson did not apply");
        const { id, revision: expectedRevision } = saved.value;
        const inScope = { workspaceId, id };

        expect(yield* Effect.flip(owner["memory.read"]({ ...view, id }))).toMatchObject({
          reason: "not-found",
        });
        expect(yield* owner["memory.read"](inScope)).toEqual(saved.value);

        const edit = {
          id,
          expectedRevision,
          title: "Release checks",
          body: "Verify the current checksum.",
          requestId: RequestId.make("owner-revise"),
        };

        const revised = yield* owner["memory.revise"](edit);
        expect(revised).toMatchObject({
          revision: 2,
          title: edit.title,
          body: edit.body,
          sourceTurn,
          scope: LessonScope.cases.Workspace.make({ workspaceId }),
          updatedBy: LessonAuthor.cases.User.make({}),
          protection: "user-protected",
        });
        expect(yield* owner["memory.revise"](edit)).toEqual(revised);
        expect(yield* memory.read(agent, { id })).toEqual(revised);
        expect(yield* owner["memory.preview"]({ workspaceId })).toEqual(yield* memory.brief(agent));
        expect((yield* owner["memory.preview"]({ workspaceId })).markdown).toContain(edit.body);
        const matching = yield* owner["memory.search"]({ workspaceId, query: "checksum" });
        expect(matching.lessons.map((lesson) => lesson.id)).toEqual([id]);
        expect(matching.lessons[0]).not.toHaveProperty("body");

        expect(yield* Effect.flip(owner["memory.forget"]({ id, expectedRevision }))).toMatchObject({
          reason: "conflict",
        });
        const receipt = yield* owner["memory.forget"]({ id, expectedRevision: revised.revision });
        expect(receipt).toEqual({ id, revision: LessonRevision.make(3) });
        expect(yield* Effect.flip(owner["memory.revise"](edit))).toMatchObject({
          reason: "conflict",
        });
        expect(yield* Effect.flip(owner["memory.read"](inScope))).toMatchObject({
          reason: "not-found",
        });
        expect(yield* owner["memory.search"]({ workspaceId })).toEqual({
          lessons: [],
          truncated: false,
        });
        expect(yield* owner["memory.preview"]({ workspaceId })).toEqual({ markdown: "" });
        expect(yield* Effect.flip(memory.read(agent, { id }))).toMatchObject({
          reason: "not-found",
        });
      })
    )
  ));

test("a memory storage defect does not put lesson text or credentials in the RPC error or logs", async () => {
  const logs: Array<unknown> = [];
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { owner } = yield* setup();
        yield* settingsWrite(owner);
        expect(yield* Effect.flip(owner["memory.revise"](revision))).toEqual(
          new SharedMemoryError({
            reason: "storage",
            message: "Shared memory could not complete this request.",
            fix: "Try again from Settings.",
          })
        );
      })
    ).pipe(
      Effect.provideService(
        Logger.CurrentLoggers,
        new Set([Logger.make((entry) => logs.push(entry))])
      )
    )
  );
  const logText = Bun.inspect(logs, { depth: 8 });
  expect(logText).not.toContain(revision.body);
  expect(logText).not.toContain(DESKTOP_KEY);
});
