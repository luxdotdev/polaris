import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { type LessonId, RequestId, SessionId, TurnId, WorkspaceId } from "@polaris/protocol";
import { Effect, Result } from "effect";
import { TestClock } from "effect/testing";
import {
  type MemoryAgent,
  type MemoryMutationReceipt,
  type MemoryWriteGuard,
  SharedMemory,
} from "../service.ts";
import { sharedMemoryLayer } from "./index.ts";

const HOUR = 60 * 60_000;

/** What the tools promise a retry. */
const WINDOW = 24 * HOUR;

const SHARE = 4;

const guard: MemoryWriteGuard = (write) => write(() => {});

type SessionName = "one" | "two";

const agentOf = (name: SessionName): MemoryAgent => {
  const sessionId = SessionId.make(name);

  return {
    kind: "agent",
    context: {
      sessionId,
      workspaceId: WorkspaceId.make("release"),
      sourceTurn: { sessionId, turnId: TurnId.make(`${name}-turn`) },
    },
  };
};

const step = gen.record({
  op: gen.constantFrom("create", "create", "revise", "forget", "retry", "retry", "wait"),
  session: gen.constantFrom<SessionName>("one", "two"),
  pick: gen.int(0, 30),
  hours: gen.constantFrom(1, 11, 12, 13, 24),
});

type Change =
  | { readonly kind: "create" }
  | { readonly kind: "revise" | "forget"; readonly on: MemoryMutationReceipt };

/** A request as first sent, and what the store answered. */
interface Sent {
  readonly name: string;
  readonly session: SessionName;
  readonly change: Change;
  receipt: MemoryMutationReceipt;
  at: number;
}

propTest(
  "a retry inside its window is applied once, and only a session's own requests of the last day limit it",
  { maxRuns: 60, timeout: 60_000 },
  property(gen.array(step, { minLength: 10, maxLength: 50 }), async (steps) => {
    const root = mkdtempSync(join(tmpdir(), "polaris-memory-retry-"));

    const program = Effect.gen(function* () {
      const store = yield* SharedMemory;
      const sent: Array<Sent> = [];
      const live = new Map<LessonId, MemoryMutationReceipt>();
      let now = 0;

      const send = (name: string, session: SessionName, change: Change) => {
        const requestId = RequestId.make(name);
        const agent = agentOf(session);
        const content = { title: `Note ${name}`, body: `Text ${name}` };

        if (change.kind === "create")
          return store.create(agent, { ...content, requestId }, guard).pipe(Effect.result);
        const ref = { id: change.on.id, expectedRevision: change.on.revision, requestId };

        return change.kind === "revise"
          ? store.revise(agent, { ...ref, ...content }, guard).pipe(Effect.result)
          : store.forget(agent, ref, guard).pipe(Effect.result);
      };

      const remembered = (request: Sent) => now - request.at < WINDOW;

      /** Sends what the store must take as new: applied, or refused by the session's own share. */
      const fresh = Effect.fnUntraced(function* (
        name: string,
        session: SessionName,
        change: Change
      ) {
        const own = sent.filter((s) => s.session === session && remembered(s)).length;
        const result = yield* send(name, session, change);

        // A forget spends the room its lesson reserved.
        if (change.kind !== "forget" && own >= SHARE) {
          expect(Result.isFailure(result) && result.failure.reason).toBe("capacity");

          return;
        }

        if (Result.isFailure(result) || result.success.kind !== "applied")
          throw new Error(`Expected ${change.kind} ${name} to apply`);
        const { id, revision } = result.success.value;

        if (change.kind === "forget") live.delete(id);
        else live.set(id, { id, revision });
        const before = sent.findIndex((s) => s.name === name);

        if (before !== -1) sent.splice(before, 1);
        sent.push({ name, session, change, receipt: { id, revision }, at: now });
      });

      const retry = Effect.fnUntraced(function* (request: Sent) {
        const { name, session, change, receipt } = request;

        if (remembered(request)) {
          expect(yield* send(name, session, change)).toEqual(
            Result.succeed({ kind: "replayed", value: receipt })
          );

          return;
        }

        if (change.kind === "create") return yield* fresh(name, session, change);

        // Forgotten by the store, it still can't apply twice: its revision is gone.
        const late = yield* send(name, session, change);
        expect(Result.isFailure(late) && late.failure.reason).toBeOneOf(["conflict", "not-found"]);
      });

      for (const [index, { op, session, pick, hours }] of steps.entries()) {
        const target = [...live.values()][pick % Math.max(live.size, 1)];
        const earlier = sent[pick % Math.max(sent.length, 1)];

        if (op === "wait") {
          yield* TestClock.adjust(hours * HOUR);
          now += hours * HOUR;
        } else if (op === "retry") {
          if (earlier !== undefined) yield* retry(earlier);
        } else if (op === "create") yield* fresh(`r-${index}`, session, { kind: op });
        else if (target !== undefined)
          yield* fresh(`r-${index}`, session, { kind: op, on: target });

        const { lessons } = yield* store.search(agentOf("one"), { limit: 20 });
        expect(new Map(lessons.map((lesson) => [lesson.id, lesson.revision]))).toEqual(
          new Map([...live.values()].map((lesson) => [lesson.id, lesson.revision]))
        );
      }
    });

    try {
      await Effect.runPromise(
        program.pipe(
          Effect.provide(sharedMemoryLayer(root, { sessionRequests: SHARE })),
          Effect.provide(TestClock.layer())
        )
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  })
);
