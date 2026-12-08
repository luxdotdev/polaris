import type { Database } from "bun:sqlite";
import { Schema } from "effect";
import { memoryError } from "./errors.ts";

const pilotBudget = { lessons: 1_024, revision: 128, guards: 16_384, requests: 16_384 };

const upTo = (maximum: number) => Schema.Int.check(Schema.isBetween({ minimum: 1, maximum }));

const Budget = Schema.Struct({
  lessons: upTo(pilotBudget.lessons),
  revision: upTo(pilotBudget.revision),
  guards: upTo(pilotBudget.guards),
  requests: upTo(pilotBudget.requests),
});

export type StoreBudget = typeof Budget.Type;

const decodeBudget = Schema.decodeUnknownSync(Budget);

/** Production uses the pilot budget; store fixtures can tighten it without a Host Setting. */
export const storeBudget = (limits?: Partial<StoreBudget>) =>
  decodeBudget({ ...pilotBudget, ...limits });

export type MutationStore = { readonly db: Database; readonly budget: StoreBudget };

export const checkLessonSlot = ({ db, budget }: MutationStore) => {
  // The AUTOINCREMENT high-water mark counts both live and retired Lesson IDs.
  const full = db
    .query("SELECT 1 FROM sqlite_sequence WHERE name = 'lessons' AND seq >= ?")
    .get(budget.lessons);

  if (full !== null) throw memoryError("capacity");
};

export const checkRevisionSlot = ({ budget }: MutationStore, revision: number) => {
  if (revision >= budget.revision) throw memoryError("capacity");
};

/** Run inside BEGIN IMMEDIATE, including any rows the current write added. */
export const checkRetainedBudget = (
  { db, budget }: MutationStore,
  { lessons = 0, guards = 0 }: { lessons?: number; guards?: number } = {}
) => {
  const liveLimit = Math.min(Math.floor(budget.guards / 2), budget.requests);

  const live = db
    .query<{ count: number }, [number]>(
      "SELECT count(*) AS count FROM (SELECT 1 FROM lessons LIMIT ?)"
    )
    .get(liveLimit + 1);

  if (!live) throw memoryError("storage");
  // Each live lesson prepays up to two new guard hashes and one receipt for owner forget.
  const charged = live.count + lessons;
  const guardRoom = budget.guards - 2 * charged - guards;

  if (
    charged > budget.requests ||
    guardRoom < 0 ||
    db.query("SELECT 1 FROM guards LIMIT 1 OFFSET ?").get(guardRoom) !== null ||
    db.query("SELECT 1 FROM requests LIMIT 1 OFFSET ?").get(budget.requests - charged) !== null
  ) {
    throw memoryError("capacity");
  }
};
