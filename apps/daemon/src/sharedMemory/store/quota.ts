import type { Database } from "bun:sqlite";
import type { SessionId, WorkspaceId } from "@polaris/protocol";
import { Schema } from "effect";
import { memoryError } from "./errors.ts";
import { scopeToken } from "./lessons.ts";
import { sessionToken } from "./requests.ts";

const hostBudget = { lessons: 1_024, revision: 128, guards: 16_384, requests: 16_384 };

/**
 * One Workspace's agents can use up to a quarter of the Host's budget, so the others can write. One Agent Session can use up to a quarter of its
 * Workspace's request rows.
 */
const withShares = (host: typeof hostBudget) => ({
  ...host,
  workspaceLessons: Math.ceil(host.lessons / 4),
  workspaceGuards: Math.ceil(host.guards / 4),
  workspaceRequests: Math.ceil(host.requests / 4),
  sessionRequests: Math.ceil(host.requests / 16),
});

const pilotBudget = withShares(hostBudget);

const upTo = (maximum: number) => Schema.Int.check(Schema.isBetween({ minimum: 1, maximum }));

const Budget = Schema.Struct({
  lessons: upTo(pilotBudget.lessons),
  revision: upTo(pilotBudget.revision),
  guards: upTo(pilotBudget.guards),
  requests: upTo(pilotBudget.requests),
  workspaceLessons: upTo(pilotBudget.workspaceLessons),
  workspaceGuards: upTo(pilotBudget.workspaceGuards),
  workspaceRequests: upTo(pilotBudget.workspaceRequests),
  sessionRequests: upTo(pilotBudget.sessionRequests),
});

export type StoreBudget = typeof Budget.Type;

const decodeBudget = Schema.decodeUnknownSync(Budget);

/** Production uses the pilot budget; store fixtures can tighten it without a Host Setting. */
export const storeBudget = (limits?: Partial<StoreBudget>) =>
  decodeBudget({ ...withShares({ ...hostBudget, ...limits }), ...limits });

export type MutationStore = {
  readonly db: Database;
  readonly budget: StoreBudget;
  /** When this write began, in epoch milliseconds. */
  readonly now: number;
};

export const checkRevisionSlot = ({ budget }: MutationStore, revision: number) => {
  if (revision >= budget.revision) throw memoryError("capacity");
};

/** Run inside BEGIN IMMEDIATE, including the row the current write added. */
export const checkSessionShare = ({ db, budget }: MutationStore, sessionId: SessionId) => {
  const over = db
    .query("SELECT 1 FROM requests WHERE session = ? LIMIT 1 OFFSET ?")
    .get(sessionToken(sessionId), budget.sessionRequests);

  if (over !== null) throw memoryError("capacity");
};

/**
 * Run inside BEGIN IMMEDIATE, as `checkRetainedBudget`. Host lessons, and receipts from before the
 * share, count only towards the Host's budget.
 */
export const checkWorkspaceShare = (
  { db, budget }: MutationStore,
  workspaceId: WorkspaceId,
  { guards = 0 }: { guards?: number } = {}
) => {
  const scope = scopeToken(workspaceId);

  const live =
    db
      .query<{ count: number }, [string, number]>(
        "SELECT count(*) AS count FROM (SELECT 1 FROM lessons WHERE workspace_id = ? LIMIT ?)"
      )
      .get(workspaceId, budget.workspaceLessons + 1)?.count ?? 0;

  const guardRoom = budget.workspaceGuards - 2 * live - guards;
  const requestRoom = budget.workspaceRequests - live;

  if (
    live > budget.workspaceLessons ||
    guardRoom < 0 ||
    requestRoom < 0 ||
    db
      .query("SELECT 1 FROM guards WHERE scope_token = ? LIMIT 1 OFFSET ?")
      .get(scope, guardRoom) !== null ||
    db
      .query("SELECT 1 FROM requests WHERE workspace = ? LIMIT 1 OFFSET ?")
      .get(scope, requestRoom) !== null
  ) {
    throw memoryError("capacity");
  }
};

/** Run inside BEGIN IMMEDIATE, including any rows the current write added. */
export const checkRetainedBudget = (
  { db, budget }: MutationStore,
  { lessons = 0, guards = 0 }: { lessons?: number; guards?: number } = {}
) => {
  const liveLimit = budget.lessons;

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
    charged > liveLimit ||
    charged > budget.requests ||
    guardRoom < 0 ||
    db.query("SELECT 1 FROM guards LIMIT 1 OFFSET ?").get(guardRoom) !== null ||
    db.query("SELECT 1 FROM requests LIMIT 1 OFFSET ?").get(budget.requests - charged) !== null
  ) {
    throw memoryError("capacity");
  }
};
