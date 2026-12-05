/**
 * Asides in the read model (ADR 0125): each session's, folded from its Aside events with the
 * fold Clients use. They change no Session State; a restart folds them again from the log.
 */
import { type Aside, AsideEvent, type EventEnvelope, foldAsideEvent } from "@polaris/protocol";
import { Schema } from "effect";
import type { SqlClient } from "effect/sql";
import type { ReadModel, SessionRecord } from "./model.ts";
import type { EventRow } from "./projection.ts";

const NONE: ReadonlyArray<Aside> = [];

/** The session's Asides, oldest first: the cleared ones, then the open one if it has one. */
export const asidesOf = (record: SessionRecord): ReadonlyArray<Aside> => record.asides ?? NONE;

/** The model after `event`; an Aside event of a session it doesn't hold changes nothing. */
export const withAsideEvent = (model: ReadModel, event: AsideEvent): ReadModel => {
  const record = model.sessions.get(event.sessionId);

  if (record === undefined) return model;
  const sessions = new Map(model.sessions);

  sessions.set(event.sessionId, { ...record, asides: foldAsideEvent(asidesOf(record), event) });

  return { ...model, sessions };
};

/** Every Aside event in the log, through `events_type` (migration 0008). */
export const asideEventRows = (sql: SqlClient.SqlClient) => sql<EventRow>`
  SELECT sequence, occurred_at, command_id, payload FROM events
  WHERE event_type IN ('AsideAsked', 'AsideAnswered', 'AsideFailed', 'AsideStopped',
    'AsideCleared') ORDER BY sequence`;

const isAsideEvent = Schema.is(AsideEvent);

/** The model with the log's Aside events folded in, as `loadModel` restores them. */
export const withLoggedAsides = (
  model: ReadModel,
  envelopes: ReadonlyArray<EventEnvelope>
): ReadModel =>
  envelopes.reduce(
    (folded, { event }) => (isAsideEvent(event) ? withAsideEvent(folded, event) : folded),
    model
  );
