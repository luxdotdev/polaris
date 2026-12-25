/**
 * Migration `0005_user_turns`: folds the event log's Turns as `model.ts` does since
 * `session.user-turns`, and writes the derived fields into the `turns` and `sessions` rows.
 */
import { type CurrentUserTurn, TurnId } from "@polaris/protocol";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { replyPreview } from "./replyPreview.ts";
import { userTurnAfter } from "./userTurns.ts";

/** The one trigger the Harness itself sets, as `harnessTriggered` reads it (ADR 0124). */
const HARNESS_TRIGGER = "BackgroundTasksReported";

interface TurnRow {
  readonly kind: "TurnStarted" | "TurnEnded" | "TurnItemCompleted";
  readonly session_id: string;
  readonly turn_id: string;
  /** The Turn's trigger tag (`TurnTrigger`); SQL null without one. */
  readonly trigger_tag: string | null;
  readonly started_at: string | null;
  readonly text: string | null;
}

interface Derived {
  readonly number: number;
  preview: string | null;
  working: boolean;
}

interface SessionFold {
  current: CurrentUserTurn | null;
  lastReply: string | null;
  readonly turns: Map<string, Derived>;
}

const started = (session: SessionFold, row: TurnRow) => {
  const known = session.turns.get(row.turn_id);

  if (known !== undefined) {
    known.working = true;

    return;
  }

  const id = TurnId.make(row.turn_id);
  const harnessStarted = row.trigger_tag === HARNESS_TRIGGER;
  const startedAt = row.started_at ?? "";
  session.current = userTurnAfter(session.current, { id, startedAt, continued: harnessStarted });
  session.turns.set(row.turn_id, { number: session.current.number, preview: null, working: true });
};

const step = (session: SessionFold, row: TurnRow) => {
  const turn = session.turns.get(row.turn_id);

  if (row.kind === "TurnStarted") started(session, row);
  else if (row.kind === "TurnEnded" && turn !== undefined) {
    turn.working = false;
    session.lastReply = turn.preview;
  } else if (turn?.working === true && row.text !== null)
    turn.preview = replyPreview(row.text) ?? turn.preview;
};

/** Each session's user Turns and reply previews, folded from the log in order. */
export const foldUserTurns = (rows: ReadonlyArray<TurnRow>): ReadonlyMap<string, SessionFold> => {
  const sessions = new Map<string, SessionFold>();

  for (const row of rows) {
    let session = sessions.get(row.session_id);

    if (session === undefined) {
      session = { current: null, lastReply: null, turns: new Map() };
      sessions.set(row.session_id, session);
    }

    step(session, row);
  }

  return sessions;
};

export const backfillUserTurns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const rows = yield* sql<TurnRow>`
    SELECT event_type AS kind,
      coalesce(json_extract(payload, '$.turn.sessionId'), session_id) AS session_id,
      coalesce(json_extract(payload, '$.turn.id'), json_extract(payload, '$.turnId')) AS turn_id,
      json_extract(payload, '$.turn.trigger._tag') AS trigger_tag,
      json_extract(payload, '$.turn.startedAt') AS started_at,
      json_extract(payload, '$.item.text') AS text
    FROM events
    WHERE event_type IN ('TurnStarted', 'TurnEnded')
      OR (event_type = 'TurnItemCompleted'
        AND json_extract(payload, '$.item._tag') = 'AssistantMessage'
        AND json_extract(payload, '$.subagentId') IS NULL)
    ORDER BY sequence`;

  for (const [sessionId, session] of foldUserTurns(rows)) {
    for (const [turnId, turn] of session.turns)
      yield* sql`UPDATE turns SET data = json_set(data,
        '$.userTurnNumber', ${turn.number}, '$.replyPreview', ${turn.preview})
        WHERE id = ${turnId}`;

    yield* sql`UPDATE sessions SET data = json_set(data,
      '$.currentUserTurn', json(${JSON.stringify(session.current)}),
      '$.lastReplyPreview', ${session.lastReply})
      WHERE id = ${sessionId}`;
  }
});

/** Migration 0019 rebuilds numbering from the Turn projection, not the event log. */
export const rebuildUserTurnNumbers = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Freeze the continuation kinds at this migration; future kinds can migrate their own rows.
  yield* sql`
    WITH numbered AS (
      SELECT id, SUM(CASE
        WHEN turn_index > 0 AND (
          json_extract(data, '$.trigger._tag') IN ('BackgroundTasksReported', 'SubagentsReported')
          OR json_extract(data, '$.idleCompaction') = 1
        ) THEN 0 ELSE 1 END) OVER (
          PARTITION BY session_id ORDER BY turn_index ROWS UNBOUNDED PRECEDING
        ) AS number
      FROM turns
    )
    UPDATE turns SET data = json_set(data, '$.userTurnNumber', numbered.number)
    FROM numbered
    WHERE turns.id = numbered.id AND json_extract(data, '$.userTurnNumber') IS NOT numbered.number`;

  yield* sql`CREATE INDEX IF NOT EXISTS turns_user_number ON turns
    (session_id, json_extract(data, '$.userTurnNumber'), turn_index)`;

  yield* sql`
    WITH summary AS MATERIALIZED (
      SELECT s.id, (
        SELECT json_object('turnId', id, 'number', json_extract(data, '$.userTurnNumber'),
          'startedAt', json_extract(data, '$.startedAt'))
        FROM turns WHERE session_id = s.id AND json_extract(data, '$.userTurnNumber') = (
          SELECT json_extract(data, '$.userTurnNumber') FROM turns WHERE session_id = s.id
          ORDER BY turn_index DESC LIMIT 1
        ) ORDER BY turn_index LIMIT 1
      ) AS current, (
        SELECT json_extract(data, '$.userTurnNumber') FROM turns WHERE session_id = s.id
          AND turn_index = json_extract(s.data, '$.acceptedThroughIndex')
      ) AS accepted
      FROM sessions s
    )
    UPDATE sessions SET data = json_set(data, '$.currentUserTurn', json(summary.current),
      '$.acceptedThroughUserTurn', summary.accepted)
    FROM summary WHERE sessions.id = summary.id AND (
      json_extract(data, '$.currentUserTurn.turnId') IS NOT json_extract(summary.current, '$.turnId')
      OR json_extract(data, '$.currentUserTurn.number') IS NOT json_extract(summary.current, '$.number')
      OR json_extract(data, '$.acceptedThroughUserTurn') IS NOT summary.accepted
    )`;
});
