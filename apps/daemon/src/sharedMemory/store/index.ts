import type { Database } from "bun:sqlite";
import {
  ForgetLessonInput,
  LessonContent,
  type LessonIdInput,
  LessonRequestId,
  LessonSearchInput,
  type RequestId,
  ReviseLessonInput,
  SHARED_MEMORY_LIMITS,
  SharedMemoryError,
} from "@polaris/protocol";
import { Clock, Effect, Layer, Schema } from "effect";
import {
  type CreateLessonInput,
  type MemoryActor,
  type MemoryAgent,
  type MemoryApprovalChange,
  type MemoryReader,
  type MemoryWriteGuard,
  SharedMemory,
} from "../service.ts";
import { existingLessonDatabase, openLessonDatabase } from "./database.ts";
import { memoryError } from "./errors.ts";
import { readLesson, renderBrief, searchLessons, workspaceOf } from "./lessons.ts";
import { applyApproved, create, forget, revise } from "./mutations.ts";
import { type MutationStore, type StoreBudget, storeBudget } from "./quota.ts";
import { approvalFingerprint, pruneRequests } from "./requests.ts";

const lazyDatabase = (root: string) => {
  let database: Database | undefined;

  return {
    get: (write: boolean, now: number) => {
      if (database === undefined && (write || existingLessonDatabase(root))) {
        database = openLessonDatabase(root, now);
      }

      return database;
    },
    close: () => database?.close(),
  };
};

const checkedSearch = Schema.decodeUnknownSync(LessonSearchInput);

const checkedCreate = Schema.decodeUnknownSync(
  Schema.Struct({
    ...LessonContent.fields,
    scope: Schema.optionalKey(Schema.Literals(["workspace", "host"])),
    requestId: LessonRequestId,
  })
);

const checkedRevision = Schema.decodeUnknownSync(ReviseLessonInput);

const checkedForget = Schema.decodeUnknownSync(ForgetLessonInput);

const storageEffect = <A>(run: (now: number) => A): Effect.Effect<A, SharedMemoryError> =>
  Effect.flatMap(Clock.currentTimeMillis, (now) =>
    Effect.try({
      try: () => run(now),
      catch: (cause) => (cause instanceof SharedMemoryError ? cause : memoryError("storage")),
    })
  );

const nowIso = Clock.currentTimeMillis.pipe(Effect.map((now) => new Date(now).toISOString()));

/** Takes the Daemon state root, never an Agent Session's checkout. The Layer opens nothing. */
export const sharedMemoryLayer = (root: string, limits?: Partial<StoreBudget>) =>
  Layer.effect(
    SharedMemory,
    Effect.gen(function* () {
      const database = yield* Effect.acquireRelease(
        Effect.sync(() => lazyDatabase(root)),
        (lazy) => Effect.sync(lazy.close)
      );

      const budget = storeBudget(limits);
      const fingerprint = approvalFingerprint();

      const search = Effect.fnUntraced(function* (reader: MemoryReader, input: LessonSearchInput) {
        return yield* storageEffect((now) => {
          const checked = checkedSearch(input);
          const limit = checked.limit ?? SHARED_MEMORY_LIMITS.defaultResults;
          const db = database.get(false, now);
          const rows = db ? searchLessons(db, workspaceOf(reader), checked.query, limit + 1) : [];

          return { lessons: rows.slice(0, limit), truncated: rows.length > limit };
        });
      });

      const read = Effect.fnUntraced(function* (reader: MemoryReader, { id }: LessonIdInput) {
        return yield* storageEffect((now) => {
          const db = database.get(false, now);
          const lesson = db ? readLesson(db, id, reader) : null;

          if (lesson === null) throw memoryError("not-found");

          return lesson;
        });
      });

      const brief = Effect.fnUntraced(function* (reader: MemoryReader) {
        return yield* storageEffect((now) => {
          const db = database.get(false, now);

          return db ? renderBrief(db, workspaceOf(reader)) : { markdown: "" };
        });
      });

      const write = <A>(guard: MemoryWriteGuard, operation: (store: MutationStore) => A) =>
        guard((verify) =>
          storageEffect((now) => {
            const db = database.get(true, now);

            if (!db) throw memoryError("storage");
            const store = { db, budget, now };
            db.transaction(pruneRequests).immediate(store);

            return db
              .transaction(() => {
                verify();

                return operation(store);
              })
              .immediate();
          })
        );

      const createLesson = Effect.fnUntraced(function* (
        actor: MemoryAgent,
        input: CreateLessonInput,
        guard: MemoryWriteGuard
      ) {
        const now = yield* nowIso;

        return yield* write(guard, (store) =>
          create(store, actor, checkedCreate(input), fingerprint, now)
        );
      });

      const reviseLesson = Effect.fnUntraced(function* (
        actor: MemoryActor,
        input: ReviseLessonInput,
        guard: MemoryWriteGuard
      ) {
        const now = yield* nowIso;

        return yield* write(guard, (store) =>
          revise(store, actor, checkedRevision(input), fingerprint, now)
        );
      });

      const forgetLesson = Effect.fnUntraced(function* (
        actor: MemoryActor,
        input: ForgetLessonInput,
        guard: MemoryWriteGuard
      ) {
        return yield* write(guard, (store) =>
          forget(store, actor, checkedForget(input), fingerprint)
        );
      });

      const commitApproval = Effect.fnUntraced(function* (
        actor: MemoryAgent,
        change: MemoryApprovalChange,
        requestId: RequestId,
        guard: MemoryWriteGuard
      ) {
        const now = yield* nowIso;

        return yield* write(guard, (store) =>
          applyApproved(store, actor, change, requestId, fingerprint, now)
        );
      });

      return SharedMemory.of({
        search,
        read,
        brief,
        create: createLesson,
        revise: reviseLesson,
        forget: forgetLesson,
        applyApproved: commitApproval,
      });
    })
  );
