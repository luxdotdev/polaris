import type { Database } from "bun:sqlite";
import {
  Lesson,
  LessonAuthor,
  type LessonContent,
  type LessonId,
  LessonScope,
  LessonSourceTurn,
  LessonSummary,
  SessionId,
  SHARED_MEMORY_LIMITS,
  type SharedMemoryBrief,
  Timestamp,
  visibleText,
  WorkspaceId,
} from "@polaris/protocol";
import { Schema } from "effect";
import type { MemoryActor, MemoryReader } from "../service.ts";
import { digest } from "./requests.ts";

const rowFields = {
  id: Lesson.fields.id,
  revision: Lesson.fields.revision,
  title: Lesson.fields.title,
  workspace_id: Schema.NullOr(WorkspaceId),
  source_session: LessonSourceTurn.fields.sessionId,
  source_turn: LessonSourceTurn.fields.turnId,
  created_at: Timestamp,
  updated_at: Timestamp,
  updated_by: Schema.NullOr(SessionId),
  protected: Schema.Literals([0, 1]),
};

const SummaryRow = Schema.Struct(rowFields);

const FullRow = Schema.Struct({ ...rowFields, body: Lesson.fields.body });

const decodeLesson = Schema.decodeUnknownSync(FullRow);

const decodeSummaries = Schema.decodeUnknownSync(Schema.Array(SummaryRow));

const decodeLessons = Schema.decodeUnknownSync(Schema.Array(FullRow));

/** An older lesson's text may hide characters; one with nothing else still needs a title and a body. */
const shown = (stored: string) => {
  const text = visibleText(stored);

  return /\S/u.test(text) ? text : "(only hidden characters)";
};

const toSummary = (row: typeof SummaryRow.Type): LessonSummary => ({
  id: row.id,
  revision: row.revision,
  title: shown(row.title),
  scope:
    row.workspace_id === null
      ? LessonScope.cases.Host.make({})
      : LessonScope.cases.Workspace.make({ workspaceId: row.workspace_id }),
  sourceTurn: { sessionId: row.source_session, turnId: row.source_turn },
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  updatedBy:
    row.updated_by === null
      ? LessonAuthor.cases.User.make({})
      : LessonAuthor.cases.Agent.make({ sessionId: row.updated_by }),
  protection: row.protected === 1 ? "user-protected" : "ordinary",
});

const toLesson = (row: typeof FullRow.Type): Lesson => ({
  ...toSummary(row),
  body: shown(row.body),
});

export const scopeToken = (workspaceId: WorkspaceId | null) =>
  workspaceId === null ? "host" : digest(["workspace", workspaceId]);

const selectSummary = `
  'L-' || l.seq AS id, l.revision, l.title, l.workspace_id, l.source_session,
  l.source_turn, l.created_at, l.updated_at, l.updated_by, l.protected
`;

const visible = "(l.workspace_id IS NULL OR l.workspace_id = ?)";

// The indexed scope narrows FTS work; the joined lesson scope is authoritative.
const matchQuery = (query: string, workspaceId: WorkspaceId | null): string | null => {
  const words = query
    .normalize("NFC")
    .match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)
    ?.slice(0, 12);

  if (!words?.length) return null;
  const scope = workspaceId === null ? "host" : `host OR "${scopeToken(workspaceId)}"`;

  return `scope_token: (${scope}) AND {title body}: (${words.map((word) => `"${word}"`).join(" AND ")})`;
};

export const workspaceOf = (reader: MemoryReader): WorkspaceId | null =>
  reader.kind === "agent" ? reader.context.workspaceId : reader.view.workspaceId;

export const readLesson = (
  db: Database,
  id: LessonId,
  actor: MemoryActor | MemoryReader
): Lesson | null => {
  const workspaceId = actor.kind === "agent" ? actor.context.workspaceId : null;
  const view = actor.kind === "user" && "view" in actor ? actor.view : null;
  const allWorkspaces = actor.kind === "user" && view === null;

  const row = db
    .query(`
    SELECT ${selectSummary}, l.body FROM lessons AS l
    WHERE l.seq = CAST(substr(?, 3) AS INTEGER) AND (? = 1 OR ${visible})
  `)
    .get(id, Number(allWorkspaces), view?.workspaceId ?? workspaceId);

  return row === null ? null : toLesson(decodeLesson(row));
};

export const searchLessons = (
  db: Database,
  workspaceId: WorkspaceId | null,
  query: string | undefined,
  limit: number
): ReadonlyArray<LessonSummary> => {
  if (query === undefined) {
    return decodeSummaries(
      db
        .query(`
      SELECT ${selectSummary} FROM lessons AS l WHERE ${visible}
      ORDER BY l.updated_at DESC, l.seq DESC LIMIT ?
    `)
        .all(workspaceId, limit)
    ).map(toSummary);
  }

  const match = matchQuery(query, workspaceId);

  if (match === null) return [];

  return decodeSummaries(
    db
      .query(`
    SELECT ${selectSummary} FROM lesson_fts AS f JOIN lessons AS l ON l.seq = f.rowid
    WHERE lesson_fts MATCH ? AND ${visible}
    ORDER BY f.rowid DESC LIMIT ?
  `)
      .all(match, workspaceId, limit)
  ).map(toSummary);
};

const briefHeading = "# MEMORY.md";

const briefSection = (lesson: Lesson) =>
  `\n\n## ${lesson.title.trim().replace(/\s+/gu, " ")}\n\n${lesson.body}`;

/** The user's own lessons come first, so agents' newer ones never push them out (V-56). */
export const renderBrief = (db: Database, workspaceId: WorkspaceId | null): SharedMemoryBrief => {
  const recent = decodeLessons(
    db
      .query(`
    SELECT ${selectSummary}, l.body FROM lessons AS l WHERE ${visible}
    ORDER BY l.protected DESC, l.updated_at DESC, l.seq DESC LIMIT ?
  `)
      .all(workspaceId, SHARED_MEMORY_LIMITS.results)
  ).map(toLesson);

  let markdown = briefHeading;

  for (const lesson of recent) {
    const section = briefSection(lesson);

    if (markdown.length + section.length <= SHARED_MEMORY_LIMITS.brief) markdown += section;
  }

  return { markdown: markdown === briefHeading ? "" : markdown };
};

type NewLesson = {
  readonly workspaceId: WorkspaceId | null;
  readonly content: LessonContent;
  readonly sourceTurn: typeof LessonSourceTurn.Type;
  readonly now: string;
};

const indexLesson = (
  db: Database,
  id: LessonId,
  workspaceId: WorkspaceId | null,
  { title, body }: LessonContent
) =>
  db
    .query(
      "INSERT INTO lesson_fts(rowid, scope_token, title, body) VALUES (CAST(substr(?, 3) AS INTEGER), ?, ?, ?)"
    )
    .run(id, scopeToken(workspaceId), title, body);

const unindex = (db: Database, id: LessonId) =>
  db.query("DELETE FROM lesson_fts WHERE rowid = CAST(substr(?, 3) AS INTEGER)").run(id);

const writeReader: MemoryActor = { kind: "user" };

export const insertLesson = (
  db: Database,
  { workspaceId, content, sourceTurn, now }: NewLesson
): Lesson => {
  const row = db
    .query(`
    INSERT INTO lessons(workspace_id, revision, title, body, source_session, source_turn,
      created_at, updated_at, updated_by, protected)
    VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, 0) RETURNING 'L-' || seq AS id
  `)
    .get(
      workspaceId,
      content.title,
      content.body,
      sourceTurn.sessionId,
      sourceTurn.turnId,
      now,
      now,
      sourceTurn.sessionId
    );

  const { id } = Schema.decodeUnknownSync(Schema.Struct({ id: Lesson.fields.id }))(row);
  indexLesson(db, id, workspaceId, content);

  return requireWrittenLesson(db, id);
};

const requireWrittenLesson = (db: Database, id: LessonId): Lesson => {
  const written = readLesson(db, id, writeReader);

  if (!written) throw new Error("Missing written lesson");

  return written;
};

export const reviseLesson = (
  db: Database,
  before: Lesson,
  workspaceId: WorkspaceId | null,
  content: LessonContent,
  actor: MemoryActor,
  now: string
): Lesson | null => {
  const by = actor.kind === "agent" ? actor.context.sessionId : null;
  const protectedFlag = actor.kind === "user" || before.protection === "user-protected";

  const result = db
    .query(`
    UPDATE lessons SET title = ?, body = ?, revision = revision + 1, updated_at = ?, updated_by = ?, protected = ?
    WHERE seq = CAST(substr(?, 3) AS INTEGER) AND revision = ?
  `)
    .run(content.title, content.body, now, by, Number(protectedFlag), before.id, before.revision);

  if (result.changes !== 1) return null;
  unindex(db, before.id);
  indexLesson(db, before.id, workspaceId, content);

  return requireWrittenLesson(db, before.id);
};

export const removeLesson = (db: Database, before: Lesson): boolean => {
  const result = db
    .query(`DELETE FROM lessons WHERE seq = CAST(substr(?, 3) AS INTEGER) AND revision = ?`)
    .run(before.id, before.revision);

  if (result.changes !== 1) return false;
  unindex(db, before.id);

  return true;
};
