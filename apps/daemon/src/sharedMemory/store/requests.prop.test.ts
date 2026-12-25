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
import { makeOldStore } from "./oldStore.testing.ts";

const HOUR = 60 * 60_000;

/** What the tools promise a retry. */
const WINDOW = 24 * HOUR;

const SHARE = 4;

/** Request rows for the whole Host, among them one kept for each live lesson's forget. */
const HOST = 24;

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
  /** Whether its row counts towards its session: one from before v4 names none. */
  charged: boolean;
  receipt: MemoryMutationReceipt;
  at: number;
}

const steps = gen.array(step, { minLength: 5, maxLength: 25 });

const upgrade = gen.record({
  version: gen.constantFrom<3 | 4>(3, 4),
  /** How much of the room left in the store old rows take. */
  filled: gen.constantFrom(0, 0.5, 1),
});

propTest(
  "a retry inside its window is applied once, and only the last day's requests limit a write, also after an upgrade",
  { maxRuns: 60, timeout: 60_000 },
  property(gen.tuple(steps, upgrade, steps), async ([before, { version, filled }, after]) => {
    const root = mkdtempSync(join(tmpdir(), "polaris-memory-retry-"));
    const sent: Array<Sent> = [];
    const live = new Map<LessonId, MemoryMutationReceipt>();
    let old = { rows: 0, at: 0 };
    let now = 0;
    let attempt = 0;

    const program = Effect.fnUntraced(function* (steps: typeof before) {
      const store = yield* SharedMemory;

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

      const remembered = (request: { readonly at: number }) => now - request.at < WINDOW;

      const refusedFor = (session: SessionName, kind: Change["kind"]) => {
        // A forget spends the room its lesson reserved.
        if (kind === "forget") return false;
        const kept = sent.filter(remembered);
        const own = kept.filter((s) => s.charged && s.session === session).length;
        const rows = kept.length + (remembered(old) ? old.rows : 0);
        const lessons = live.size + Number(kind === "create");

        return own >= SHARE || rows + 1 + lessons > HOST;
      };

      /** Sends what the store must take as new: applied, or refused for want of room. */
      const fresh = Effect.fnUntraced(function* (
        name: string,
        session: SessionName,
        change: Change
      ) {
        const refused = refusedFor(session, change.kind);
        const result = yield* send(name, session, change);

        if (refused) {
          expect(Result.isFailure(result) && result.failure.reason).toBe("capacity");

          return;
        }

        if (Result.isFailure(result) || result.success.kind !== "applied")
          throw new Error(`Expected ${change.kind} ${name} to apply`);
        const { id, revision } = result.success.value;

        if (change.kind === "forget") live.delete(id);
        else live.set(id, { id, revision });
        const expired = sent.findIndex((s) => s.name === name);

        if (expired !== -1) sent.splice(expired, 1);
        sent.push({ name, session, change, charged: true, receipt: { id, revision }, at: now });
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

      // Opens the store, which starts the windows of its untimed rows.
      yield* store.search(agentOf("one"), {});

      for (const { op, session, pick, hours } of steps) {
        const name = `r-${attempt++}`;
        const target = [...live.values()][pick % Math.max(live.size, 1)];
        const earlier = sent[pick % Math.max(sent.length, 1)];

        if (op === "wait") {
          yield* TestClock.adjust(hours * HOUR);
          now += hours * HOUR;
        } else if (op === "retry") {
          if (earlier !== undefined) yield* retry(earlier);
        } else if (op === "create") yield* fresh(name, session, { kind: op });
        else if (target !== undefined) yield* fresh(name, session, { kind: op, on: target });

        const { lessons } = yield* store.search(agentOf("one"), { limit: 20 });
        expect(new Map(lessons.map((lesson) => [lesson.id, lesson.revision]))).toEqual(
          new Map([...live.values()].map((lesson) => [lesson.id, lesson.revision]))
        );
      }
    });

    const run = (steps: typeof before) =>
      program(steps).pipe(
        Effect.provide(
          sharedMemoryLayer(root, {
            requests: HOST,
            workspaceRequests: HOST,
            sessionRequests: SHARE,
          })
        )
      );

    const upgraded = Effect.gen(function* () {
      yield* run([...before, { op: "create", session: "one", pick: 0, hours: 1 }]);

      // The rows the store holds at the upgrade, all untimed; the rest are gone for good.
      const kept = sent.filter((request) => now - request.at < WINDOW);
      const room = HOST - kept.length - live.size;
      old = { rows: Math.floor(room * filled), at: now };
      makeOldStore(root, { version, rows: old.rows, workspace: null });

      for (const request of kept) Object.assign(request, { charged: false, at: now });
      yield* run(after);
    });

    try {
      await Effect.runPromise(upgraded.pipe(Effect.provide(TestClock.layer())));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  })
);
