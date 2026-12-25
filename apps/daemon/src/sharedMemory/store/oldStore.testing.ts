import { Database } from "bun:sqlite";
import type { WorkspaceId } from "@polaris/protocol";
import { lessonStorePath } from "./database.ts";
import { scopeToken } from "./lessons.ts";

const downgrade = `
  DROP INDEX requests_session;
  DROP INDEX requests_saved_at;
  ALTER TABLE requests DROP COLUMN session;
  ALTER TABLE requests DROP COLUMN saved_at;
  PRAGMA user_version = 3;
`;

type OldRows = {
  readonly version: 3 | 4;
  /** Request rows to add, as if agents had saved and forgotten that many lessons. */
  readonly rows: number;
  readonly workspace: WorkspaceId | null;
};

/** Turns a closed store into one from before requests had a time: v3, or v4 with rows still untimed. */
export const makeOldStore = (root: string, { version, rows, workspace }: OldRows) => {
  using db = new Database(lessonStorePath(root), { strict: true });

  db.exec(version === 3 ? downgrade : "UPDATE requests SET saved_at = NULL, session = NULL");

  const insert = db.query(
    "INSERT INTO requests(key, input, lesson_id, revision, workspace) VALUES (?, 'old', 'old', 1, ?)"
  );

  const scope = workspace === null ? null : scopeToken(workspace);

  db.transaction(() => {
    for (let row = 0; row < rows; row++) insert.run(`old-${row}`, scope);
  })();
};
