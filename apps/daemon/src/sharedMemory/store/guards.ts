import type { Database } from "bun:sqlite";
import type { Lesson, LessonContent, LessonId, WorkspaceId } from "@polaris/protocol";
import { scopeToken } from "./lessons.ts";
import { digest } from "./requests.ts";

const normalize = (text: string) =>
  text.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu, " ");

const titleKey = (title: string) => normalize(title.replace(/\p{P}+/gu, " ")) || normalize(title);

const fingerprints = ({ title, body }: LessonContent) =>
  [digest(["title", titleKey(title)]), digest(["body", normalize(body)])] as const;

export const newGuardCount = (
  db: Database,
  workspaceId: WorkspaceId | null,
  id: LessonId,
  before: LessonContent,
  after?: LessonContent
) => {
  const exists = db.query(`
    SELECT 1 FROM guards WHERE scope_token = ? AND fingerprint = ?
    AND lesson_seq = CAST(substr(?, 3) AS INTEGER)
  `);

  const scope = scopeToken(workspaceId);
  const hashes = new Set([...fingerprints(before), ...(after ? fingerprints(after) : [])]);

  return Array.from(hashes).filter((hash) => exists.get(scope, hash, id) === null).length;
};

export const rememberGuard = (
  db: Database,
  workspaceId: WorkspaceId | null,
  id: LessonId,
  content: LessonContent
) => {
  const add = db.query(`
    INSERT OR IGNORE INTO guards(scope_token, fingerprint, lesson_seq)
    VALUES (?, ?, CAST(substr(?, 3) AS INTEGER))
  `);

  for (const fingerprint of fingerprints(content))
    add.run(scopeToken(workspaceId), fingerprint, id);
};

/** Host corrections also apply in the caller's Workspace; never inspect any other Workspace. */
export const isGuarded = (
  db: Database,
  workspaceId: WorkspaceId,
  content: LessonContent,
  except: Lesson["id"] | null = null
): boolean =>
  db
    .query(`
    SELECT 1 FROM guards AS g WHERE scope_token IN ('host', ?) AND fingerprint IN (?, ?)
    AND (? IS NULL OR g.lesson_seq <> CAST(substr(?, 3) AS INTEGER))
    AND NOT EXISTS (SELECT 1 FROM lessons AS l WHERE l.seq = g.lesson_seq AND l.protected = 0)
    LIMIT 1
  `)
    .get(scopeToken(workspaceId), ...fingerprints(content), except, except) !== null;
