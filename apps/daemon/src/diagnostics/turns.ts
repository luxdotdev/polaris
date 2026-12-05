/**
 * The bundle's `turns.csv`: the Host's newest Turns with their timings, how an interrupt went
 * and why a Turn failed. Ids and times only; never a prompt, reply or session title.
 */
import { type HarnessKind, type Turn, TurnItem } from "@polaris/protocol";
import { Option, Schema } from "effect";
import type { ReadModel } from "../store/model.ts";

/** At most this many rows, newest first. */
export const TURN_ROWS = 500;

export interface TurnRow {
  readonly harness: HarnessKind;
  readonly turn: Turn;
  /** The message of the Turn's last Error item; null when it recorded none. */
  readonly failure: string | null;
}

/**
 * When Stop was asked for: `Turn.interruptRequestedAt`, which ENG-1131's `InterruptRequested`
 * adds. Read by decoding so this column fills in once that field exists, and stays empty before.
 */
const InterruptRequest = Schema.Struct({
  interruptRequestedAt: Schema.optional(Schema.NullOr(Schema.String)),
});

const interruptRequestedAt = (turn: Turn): string | null =>
  Option.getOrNull(Schema.decodeUnknownOption(InterruptRequest)(turn))?.interruptRequestedAt ??
  null;

/** The newest Turns across every session the model holds, newest first. */
export const recentTurns = (model: ReadModel, limit = TURN_ROWS) =>
  [...model.sessions.values()]
    .flatMap((record) => record.turns.map((turn) => ({ harness: record.session.harness, turn })))
    .sort((a, b) => b.turn.startedAt.localeCompare(a.turn.startedAt))
    .slice(0, limit);

/** The last Error item's message of each Turn that has one. */
export const failuresOf = (items: ReadonlyMap<string, ReadonlyArray<TurnItem>>) =>
  new Map(
    [...items].flatMap(([turnId, list]) => {
      const error = list.findLast(TurnItem.guards.Error);

      return error === undefined ? [] : [[turnId, error.message] as const];
    })
  );

export const TURN_COLUMNS = [
  "session_id",
  "harness",
  "turn",
  "status",
  "started_at",
  "ended_at",
  "duration_ms",
  "interrupt_requested_at",
  "interrupt_acknowledged_at",
  "interrupt_ms",
  "failure",
] as const;

const between = (from: string | null, to: string | null) =>
  from === null || to === null ? null : Date.parse(to) - Date.parse(from);

const cell = (value: string | number | null) => {
  const raw = value === null ? "" : String(value);
  // A spreadsheet would run a cell starting with one of these as a formula.
  const text = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;

  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

const rowCells = ({ harness, turn, failure }: TurnRow) => {
  const requested = interruptRequestedAt(turn);
  // The Turn's `TurnEnded` is the Harness's acknowledgement that it stopped.
  const acknowledged = turn.status === "interrupted" ? turn.endedAt : null;

  return [
    turn.sessionId,
    harness,
    turn.index + 1,
    turn.status,
    turn.startedAt,
    turn.endedAt,
    between(turn.startedAt, turn.endedAt),
    requested,
    acknowledged,
    between(requested, acknowledged),
    failure === null ? null : failure.replace(/\s+/g, " ").slice(0, 500),
  ];
};

/** RFC 4180 CSV with a header row; `failure` is one line of at most 500 characters. */
export const turnsCsv = (rows: ReadonlyArray<TurnRow>) =>
  [TURN_COLUMNS, ...rows.map(rowCells)]
    .map((cells) => cells.map(cell).join(","))
    .join("\r\n")
    .concat("\r\n");
