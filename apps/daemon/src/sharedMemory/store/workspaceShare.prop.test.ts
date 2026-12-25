import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { type Lesson, RequestId, SessionId, TurnId, WorkspaceId } from "@polaris/protocol";
import { Effect, Match } from "effect";
import { type MemoryAgent, type MemoryWriteGuard, SharedMemory } from "../service.ts";
import { sharedMemoryLayer } from "./index.ts";

/** Small enough that a run fills one Workspace's share, and would fill the Host without it. */
const LIMITS = {
  lessons: 8,
  guards: 32,
  requests: 24,
  workspaceLessons: 3,
  workspaceGuards: 12,
  workspaceRequests: 8,
  // As wide as the Workspace's, so that share is the one a run reaches.
  sessionRequests: 8,
};

const guard: MemoryWriteGuard = (write) => write(() => {});

const agentIn = (workspace: string, session: string, turn: number): MemoryAgent => {
  const sessionId = SessionId.make(session);

  return {
    kind: "agent",
    context: {
      sessionId,
      workspaceId: WorkspaceId.make(workspace),
      sourceTurn: { sessionId, turnId: TurnId.make(`${session}-${turn}`) },
    },
  };
};

const action = gen.record({
  session: gen.constantFrom("busy-1", "busy-2"),
  kind: gen.constantFrom("create", "create", "revise", "forget", "abandon a Host lesson"),
});

propTest(
  "whatever one Workspace's agents write without Approval, another Workspace can save, edit and forget",
  { maxRuns: 60, timeout: 60_000 },
  property(gen.array(action, { minLength: 10, maxLength: 60 }), async (actions) => {
    const root = mkdtempSync(join(tmpdir(), "polaris-memory-share-"));

    const program = Effect.gen(function* () {
      const store = yield* SharedMemory;
      const live: Array<Pick<Lesson, "id" | "revision">> = [];
      const latest = () => live.at(-1);

      for (const [index, { session, kind }] of actions.entries()) {
        const agent = agentIn("busy", session, index);
        const requestId = RequestId.make(`busy-${index}`);
        const content = { title: `Note ${index}`, body: `Text ${index}` };
        const target = latest();

        const write = Match.value(kind).pipe(
          Match.when("create", () => store.create(agent, { ...content, requestId }, guard)),
          Match.when("abandon a Host lesson", () =>
            store.create(agent, { ...content, scope: "host", requestId }, guard)
          ),
          Match.orElse((change) => {
            if (target === undefined) return Effect.void;
            const ref = { id: target.id, expectedRevision: target.revision, requestId };

            return change === "revise"
              ? store.revise(agent, { ...ref, ...content }, guard)
              : store.forget(agent, ref, guard);
          })
        );

        const result = yield* write.pipe(
          Effect.catchTag("SharedMemoryError", ({ reason }) => {
            expect(reason).toBe("capacity");

            return Effect.void;
          })
        );

        if (result === undefined || result.kind !== "applied") continue;

        if (kind !== "create") live.pop();

        if (kind !== "forget") live.push(result.value);
      }

      const other = agentIn("quiet", "quiet-1", 0);
      const asked = (name: string) => ({ requestId: RequestId.make(name) });
      const note = { title: "Release checklist", body: "Confirm the checksum." };
      const saved = yield* store.create(other, { ...note, ...asked("save") }, guard);

      if (saved.kind !== "applied") throw new Error("Expected a saved lesson");

      const edited = yield* store.revise(
        other,
        { id: saved.value.id, expectedRevision: saved.value.revision, ...note, ...asked("edit") },
        guard
      );

      if (edited.kind !== "applied") throw new Error("Expected an edited lesson");
      yield* store.forget(
        other,
        { id: edited.value.id, expectedRevision: edited.value.revision, ...asked("forget") },
        guard
      );
    });

    try {
      await Effect.runPromise(program.pipe(Effect.provide(sharedMemoryLayer(root, LIMITS))));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  })
);
