import { Database, SQLiteError } from "bun:sqlite";
import { pathToFileURL } from "node:url";
import { Option, Schema } from "effect";
import { writeInSlices, yieldToLoop } from "./scan.ts";
import type { FileRecord, UsageRow, UsageWriter } from "./writer.ts";

const nonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const count = Schema.optional(Schema.NullOr(nonNegativeInt));

const isClockMs = Schema.is(nonNegativeInt);

const CLOCK_SKEW_MS = 86_400_000;

const maybeId = Schema.optional(Schema.NullOr(Schema.String));

const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      time: Schema.optional(Schema.Struct({ created: count, completed: count })),
      model: Schema.optional(Schema.NullOr(Schema.Struct({ id: maybeId, providerID: maybeId }))),
      modelID: maybeId,
      providerID: maybeId,
      cost: Schema.optional(Schema.Unknown),
      tokens: Schema.Struct({
        input: count,
        output: count,
        reasoning: count,
        cache: Schema.optional(Schema.Struct({ read: count, write: count })),
      }),
    })
  )
);

const hasCost = Schema.is(Schema.Finite.check(Schema.isGreaterThan(0)));

const decodeBoundary = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ type: Schema.Literal("through"), messageID: Schema.String })
  )
);

const decodeWatermark = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      table: Schema.Literals(["session_message", "message"]),
      lastUpdatedMs: nonNegativeInt,
    })
  )
);

type Table = "session_message" | "message";

interface Message {
  readonly rowid: number;
  readonly id: string;
  readonly session_id: string;
  readonly seq: number;
  readonly time_created: number;
  readonly time_updated: number;
  readonly data: string | null;
}

const tableOf = (db: Database): Table | null => {
  const table = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");

  if (table.get("session_message") !== null) return "session_message";

  return table.get("message") === null ? null : "message";
};

// OpenCode 2.4 has no time_updated index. Page by rowid and apply the inclusive
// watermark within each page, so no SELECT needs to scan/sort the whole table.
const PAGE = 128;

const pages = (db: Database, table: Table) => {
  const v2 = table === "session_message";

  const assistant = v2
    ? "type = 'assistant'"
    : "CASE WHEN json_valid(data) THEN json_extract(data, '$.role') = 'assistant' END";

  return db.query<Message, [number, number]>(`
    SELECT rowid, id, session_id, ${v2 ? "seq" : "0 AS seq"}, time_created, time_updated,
      CASE WHEN time_updated >= ?1 THEN CASE WHEN ${assistant} THEN data END END AS data
    FROM ${table} WHERE rowid > ?2 ORDER BY rowid LIMIT ${PAGE}
  `);
};

type Session = {
  readonly parent_id: string | null;
  readonly fork_boundary: string | number | null;
};

const sessionInfo = (db: Database, table: Table) => {
  const sessions = new Map<string, Session | null>();
  const v2 = table === "session_message";
  const sessionTable = v2 ? "session_v2" : "session";
  const hasSessions = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");

  const query =
    hasSessions.get(sessionTable) === null
      ? null
      : db.query<Session, [string]>(
          `SELECT parent_id, ${v2 ? "fork_boundary" : "NULL AS fork_boundary"} FROM ${sessionTable} WHERE id = ?`
        );

  return (id: string): Session | null => {
    const cached = sessions.get(id);

    if (cached !== undefined) return cached;
    const row = query?.get(id) ?? null;
    sessions.set(id, row);

    return row;
  };
};

type SessionInfo = ReturnType<typeof sessionInfo>;

const rootSession = (session: SessionInfo, id: string) => {
  const seen = new Set([id]);
  let native = id;

  for (
    let parent = session(native)?.parent_id;
    parent && !seen.has(parent);
    parent = session(native)?.parent_id
  ) {
    native = parent;
    seen.add(parent);
  }

  return native;
};

const forkFilter = (db: Database, table: Table, session: SessionInfo) => {
  const bounds = new Map<string, number>();

  const seq =
    table === "session_message"
      ? db.query<{ seq: number }, [string, string]>(
          "SELECT seq FROM session_message WHERE session_id = ? AND id = ?"
        )
      : null;

  return (id: string) => {
    const cached = bounds.get(id);

    if (cached !== undefined) return cached;
    const boundary = session(id)?.fork_boundary;
    let through = -1;

    if (boundary !== null && boundary !== undefined) {
      if (/^\d+$/.test(String(boundary))) through = Number(boundary);
      else {
        const value = Option.getOrUndefined(decodeBoundary(boundary));

        if (value !== undefined) through = seq?.get(id, value.messageID)?.seq ?? -1;
      }
    }

    bounds.set(id, through);

    return through;
  };
};

const parse = (
  message: Message,
  table: Table,
  session: SessionInfo,
  latest: number
): UsageRow | undefined => {
  const data = Option.getOrUndefined(decodeMessage(message.data));

  if (data === undefined) return undefined;
  const { time, tokens } = data;

  if (Math.max(time?.completed ?? 0, time?.created ?? 0) > latest) return undefined;
  const input = tokens.input ?? 0;
  const cacheRead = tokens.cache?.read ?? 0;
  const cacheWrite = tokens.cache?.write ?? 0;
  const reasoning = tokens.reasoning ?? 0;
  const output = (tokens.output ?? 0) + reasoning;
  const context = input + cacheRead + cacheWrite;

  if (context + output === 0) return undefined;
  const v2 = table === "session_message";
  const id = v2 ? data.model?.id : data.modelID;
  const provider = v2 ? data.model?.providerID : data.providerID;

  return {
    harness: "opencode",
    native: rootSession(session, message.session_id),
    ts: time?.completed ?? time?.created ?? message.time_created,
    model: id && provider ? `${provider}/${id}` : id || "unknown",
    input,
    cacheRead,
    cacheWrite,
    cacheWrite1h: 0,
    output,
    reasoning,
    context,
    cost: hasCost(data.cost) ? data.cost : null,
  };
};

const readMessages = async (
  db: Database,
  writer: UsageWriter,
  table: Table,
  { since, latest }: { since: number; latest: number },
  immutable: boolean
) => {
  const page = pages(db, table);
  const session = sessionInfo(db, table);
  const forkThrough = forkFilter(db, table, session);
  let lastUpdatedMs = since;
  let afterRow = 0;

  for (;;) {
    const rows = page.all(since, afterRow);
    const last = rows.at(-1);

    if (last === undefined) return lastUpdatedMs;
    afterRow = last.rowid;
    await writeInSlices(rows, writer.transaction, (message) => {
      if (
        message.data === null ||
        !isClockMs(message.time_updated) ||
        !isClockMs(message.time_created) ||
        Math.max(message.time_updated, message.time_created) > latest
      )
        return;

      if (message.seq <= forkThrough(message.session_id)) return;
      const row = parse(message, table, session, latest);

      if (row === undefined) return;
      lastUpdatedMs = Math.max(lastUpdatedMs, message.time_updated);
      const key = `opencode\u0000${message.id}`;

      // A checkpoint-only fallback may be older than a row already read from the WAL.
      if (immutable) writer.insertUsage(row, key);
      else writer.upsertUsage(row, key);
    });
  }
};

const scanDatabase = async (writer: UsageWriter, file: FileRecord, immutable: boolean) => {
  const filename = immutable ? `${pathToFileURL(file.path).href}?mode=ro&immutable=1` : file.path;
  using db = new Database(filename, { readonly: true });
  // Never wait synchronously for OpenCode's WAL lock; the next pass can retry (ADR 0009).
  db.run("PRAGMA busy_timeout = 0");
  // Keep one read snapshot, so updates during a yielding scan are left for the next pass.
  db.run("BEGIN");
  const table = tableOf(db);

  if (table === null) return;
  const saved = Option.getOrUndefined(decodeWatermark(file.state));
  const latest = Date.now() + CLOCK_SKEW_MS;
  const since = saved?.table === table && saved.lastUpdatedMs <= latest ? saved.lastUpdatedMs : 0;
  const lastUpdatedMs = await readMessages(db, writer, table, { since, latest }, immutable);

  if (!immutable) writer.putFile({ ...file, state: JSON.stringify({ table, lastUpdatedMs }) });
};

export const indexOpenCode = async (writer: UsageWriter, file: FileRecord) => {
  try {
    await scanDatabase(writer, file, false);
  } catch (error) {
    if (!(error instanceof SQLiteError)) throw error;

    if (!/^SQLITE_(?:READONLY|CANTOPEN)/.test(error.code ?? "")) return;
    await yieldToLoop();

    try {
      await scanDatabase(writer, file, true);
    } catch (fallback) {
      if (!(fallback instanceof SQLiteError)) throw fallback;
    }
  }
};
