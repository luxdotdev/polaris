import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestId, SessionId, TurnId, WorkspaceId } from "@polaris/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { type MemoryAgent, type MemoryWriteGuard, SharedMemory } from "../service.ts";
import { lessonStorePath } from "./database.ts";
import { sharedMemoryLayer } from "./index.ts";

const DAY = 24 * 60 * 60_000;

const guard: MemoryWriteGuard = (write) => write(() => {});

const agentOf = (session: string): MemoryAgent => {
  const sessionId = SessionId.make(session);

  return {
    kind: "agent",
    context: {
      sessionId,
      workspaceId: WorkspaceId.make("release"),
      sourceTurn: { sessionId, turnId: TurnId.make(`${session}-turn`) },
    },
  };
};

const looping = agentOf("looping");

const note = (name: string) => ({
  title: `Note ${name}`,
  body: `Text ${name}`,
  requestId: RequestId.make(name),
});

const run = async <A, E>(
  use: (store: SharedMemory["Service"], root: string) => Effect.Effect<A, E>
) => {
  const root = mkdtempSync(join(tmpdir(), "polaris-memory-requests-"));

  const layer = sharedMemoryLayer(root, {
    requests: 64,
    workspaceRequests: 16,
    sessionRequests: 8,
  });

  try {
    return await Effect.runPromise(
      SharedMemory.use((store) => use(store, root)).pipe(
        Effect.provide(layer),
        Effect.provide(TestClock.layer())
      )
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

test("V-63: an Agent Session that saves and forgets until refused runs out alone, for a day", () =>
  run((store) =>
    Effect.gen(function* () {
      const cycle = (round: number) =>
        Effect.gen(function* () {
          const saved = yield* store.create(looping, note(`save-${round}`), guard);

          if (saved.kind !== "applied") throw new Error("Expected a saved lesson");
          const { id, revision } = saved.value;
          const requestId = RequestId.make(`forget-${round}`);
          yield* store.forget(looping, { id, expectedRevision: revision, requestId }, guard);
        });

      const refused = yield* Effect.flip(
        Effect.forEach(
          Array.from({ length: 64 }, (_, round) => round),
          cycle
        )
      );

      expect(refused.reason).toBe("capacity");

      const save = (agent: MemoryAgent, name: string) => store.create(agent, note(name), guard);
      expect((yield* save(agentOf("other"), "other")).kind).toBe("applied");

      yield* TestClock.adjust(DAY - 1);
      expect((yield* Effect.flip(save(looping, "early"))).reason).toBe("capacity");
      yield* TestClock.adjust(1);
      expect((yield* save(looping, "next-day")).kind).toBe("applied");
    })
  ));

test.each([
  ["saved before rows had a time", null],
  ["saved by a clock since set back", 400 * DAY],
])("a request %s is still answered for a day from the next write, then dropped", (_name, at) =>
  run((store, root) =>
    Effect.gen(function* () {
      const input = note("save");
      yield* store.create(looping, input, guard);
      using db = new Database(lessonStorePath(root));
      db.query("UPDATE requests SET saved_at = ?").run(at);

      yield* store.create(looping, note("next"), guard);
      yield* TestClock.adjust(DAY - 1);
      expect((yield* store.create(looping, input, guard)).kind).toBe("replayed");
      yield* TestClock.adjust(1);
      yield* store.create(looping, note("last"), guard);
      expect(db.query("SELECT count(*) AS kept FROM requests").get()).toEqual({ kept: 1 });
    })
  )
);

test("an Approval's retry window starts when its change is applied", () =>
  run((store) =>
    Effect.gen(function* () {
      const input = { ...note("host"), scope: "host" as const };
      const asked = yield* store.create(looping, input, guard);

      if (asked.kind !== "approval-required") throw new Error("Expected a pending Approval");
      yield* TestClock.adjust(50_000);
      const saved = yield* store.applyApproved(looping, asked.change, input.requestId, guard);
      yield* TestClock.adjust(DAY - 1);
      expect(yield* store.create(looping, input, guard)).toEqual({
        kind: "replayed",
        value: { id: saved.id, revision: saved.revision },
      });
    })
  ));
