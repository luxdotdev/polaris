/** Sessions that end drop what the preview kept for them, through the real event store. */
import { expect, test } from "bun:test";
import {
  AgentSession,
  AppId,
  AppRef,
  AppWindow,
  DomainEvent,
  SessionId,
  Workspace,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Layer, Option, Stream } from "effect";
import { EventStore } from "../../store/EventStore.ts";
import { forgetEnded } from "./ended.ts";
import { PreviewTargets } from "./targets.ts";

const at = "2026-11-06T21:20:00.000Z";

const gone = WorkspaceId.make("ws-gone");

const kept = WorkspaceId.make("ws-kept");

const app = new AppRef({ id: AppId.make("com.apple.TextEdit"), name: "TextEdit" });

const window = new AppWindow({ id: "7", title: "Untitled" });

const registered = (id: WorkspaceId) =>
  DomainEvent.cases.WorkspaceRegistered.make({
    workspace: new Workspace({
      id,
      path: `/code/${id}`,
      name: id,
      isGitRepo: false,
      worktreeRoot: `/code/${id}.worktrees`,
      hidden: false,
      registeredAt: at,
    }),
  });

const created = (id: SessionId, workspaceId: WorkspaceId) =>
  DomainEvent.cases.SessionCreated.make({
    session: new AgentSession({
      id,
      workspaceId,
      harness: "claude",
      title: id,
      cwd: `/code/${workspaceId}`,
      worktreeId: null,
      state: "idle",
      permissionMode: "supervised",
      model: null,
      effort: null,
      parentSessionId: null,
      forkedFromTurnId: null,
      harnessCursor: null,
      turnCount: 0,
      contextUsage: null,
      lastError: null,
      createdAt: at,
      updatedAt: at,
    }),
  });

const ended = SessionId.make("ended");

const other = SessionId.make("other");

test.each([
  [
    "archived",
    DomainEvent.cases.SessionStateChanged.make({
      sessionId: ended,
      state: "archived",
      reason: null,
    }),
  ],
  ["removed with its Workspace", DomainEvent.cases.WorkspaceRemoved.make({ workspaceId: gone })],
])("a session that is %s loses its target and screenshot; the others keep theirs", (_, end) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const targets = yield* PreviewTargets;

      const commit = (...events: ReadonlyArray<DomainEvent>) =>
        store.commit({ commandId: null, decide: () => Effect.succeed(events) });

      yield* commit(registered(gone), registered(kept), created(ended, gone), created(other, kept));
      yield* forgetEnded(targets);

      for (const id of [ended, other])
        yield* targets.acted(id, {
          app,
          window,
          screenshot: { image: new Uint8Array([1]), takenAt: 1 },
        });

      // An idle session's own changes end nothing: were they to, the target would be gone below.
      yield* commit(
        DomainEvent.cases.SessionStateChanged.make({
          sessionId: other,
          state: "idle",
          reason: null,
        }),
        end
      );
      yield* targets.watch(ended).pipe(Stream.filter(Option.isNone), Stream.runHead);

      expect(yield* targets.screenshot(ended)).toEqual(Option.none());
      expect(yield* targets.target(other)).toEqual(Option.some({ app, window }));
      expect(Option.isSome(yield* targets.screenshot(other))).toBe(true);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(EventStore.layerSqlite(":memory:"), PreviewTargets.layer))
    )
  )
);
