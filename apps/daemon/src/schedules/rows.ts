/** The `schedules` projection table: one row per Schedule as folded, loaded back on start. */
import { Schedule, ScheduleShortId } from "@polaris/protocol";
import { Effect } from "effect";
import type { SqlClient } from "effect/sql";
import { json } from "../store/json.ts";
import type { ScheduleEvent } from "./eventTags.ts";
import { replayedSchedule, type ScheduleBook, scheduleIdOf } from "./fold.ts";

const ScheduleJson = json(Schedule);

/** The row `event` leaves: the Schedule as folded after it, or none once cancelled. */
export const writeScheduleRow = (
  sql: SqlClient.SqlClient,
  event: ScheduleEvent,
  after: ScheduleBook | undefined
) => {
  const id = scheduleIdOf(event);
  const schedule = after?.schedules.get(id);

  return schedule === undefined
    ? sql`DELETE FROM schedules WHERE id = ${id}`
    : sql`INSERT OR REPLACE INTO schedules ${sql.insert({
        id,
        workspace_id: schedule.workspaceId,
        data: ScheduleJson.encode(schedule),
      })}`;
};

const numberOf = (shortId: ScheduleShortId) => Number(shortId.slice(1));

/** The book as the table holds it; `made` counts every Schedule ever created, cancelled ones too. */
export const loadScheduleBook = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    const rows = yield* sql<{ data: string }>`SELECT data FROM schedules`;

    const [created] = yield* sql<{ made: number }>`
      SELECT COUNT(*) AS made FROM events WHERE event_type = 'ScheduleCreated'`;

    const schedules = rows.map((row) => replayedSchedule(ScheduleJson.decode(row.data)));
    const highest = Math.max(0, ...schedules.map((s) => numberOf(s.shortId)));

    return {
      schedules: new Map(schedules.map((s) => [s.id, s])),
      made: Math.max(created?.made ?? 0, highest),
    } satisfies ScheduleBook;
  });

/** Migration `0018_schedules`. */
export const createSchedulesTable = (sql: SqlClient.SqlClient) => sql`
  CREATE TABLE IF NOT EXISTS schedules (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    data TEXT NOT NULL
  ) WITHOUT ROWID`;
