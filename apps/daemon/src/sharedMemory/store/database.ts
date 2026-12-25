import { Database } from "bun:sqlite";
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
} from "node:fs";
import { join } from "node:path";

export const lessonStoreDirectory = (root: string) => join(root, "shared-memory");

export const lessonStorePath = (root: string) => join(lessonStoreDirectory(root), "lessons.sqlite");

const schema = `
  CREATE TABLE lessons (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id TEXT,
    revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    source_session TEXT NOT NULL,
    source_turn TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT,
    protected INTEGER NOT NULL CHECK (protected IN (0, 1))
  );
  CREATE INDEX lessons_scope_recent ON lessons(workspace_id, updated_at DESC, seq DESC);
  CREATE VIRTUAL TABLE lesson_fts USING fts5(scope_token, title, body, tokenize='unicode61 remove_diacritics 2');
  INSERT INTO lesson_fts(lesson_fts, rank) VALUES ('secure-delete', 1);
  CREATE TABLE guards (
    scope_token TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    lesson_seq INTEGER NOT NULL,
    PRIMARY KEY(scope_token, fingerprint, lesson_seq)
  ) WITHOUT ROWID;
  CREATE TABLE requests (
    key TEXT PRIMARY KEY NOT NULL,
    input TEXT NOT NULL,
    pending TEXT,
    lesson_id TEXT,
    revision INTEGER
  ) WITHOUT ROWID;
  PRAGMA user_version = 1;
`;

const addApprovalTurn = `
  ALTER TABLE requests ADD COLUMN approval_turn TEXT;
  CREATE UNIQUE INDEX requests_approval_turn ON requests(approval_turn)
    WHERE approval_turn IS NOT NULL;
  PRAGMA user_version = 2;
`;

/** The Workspace a request is charged to, as a scope token; null before v3 and for Host lessons the owner edits. */
const addRequestWorkspace = `
  ALTER TABLE requests ADD COLUMN workspace TEXT;
  CREATE INDEX requests_workspace ON requests(workspace) WHERE workspace IS NOT NULL;
  PRAGMA user_version = 3;
`;

/** When each row was saved, so it can go once no retry is due, and the Agent Session that asked, as a digest. */
const addRequestAge = `
  ALTER TABLE requests ADD COLUMN saved_at INTEGER;
  ALTER TABLE requests ADD COLUMN session TEXT;
  CREATE INDEX requests_saved_at ON requests(saved_at);
  CREATE INDEX requests_session ON requests(session) WHERE session IS NOT NULL;
  PRAGMA user_version = 4;
`;

const privateDirectory = (directory: string) => {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);

  if (!stat.isDirectory() || (process.getuid && process.getuid() !== stat.uid)) {
    throw new Error("Invalid lesson store directory");
  }

  if (process.platform !== "win32") chmodSync(directory, 0o700);
};

const privateFile = (path: string) => {
  const fd = openSync(
    path,
    constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    0o600
  );

  try {
    const stat = fstatSync(fd);

    if (!stat.isFile() || stat.nlink !== 1 || (process.getuid && process.getuid() !== stat.uid)) {
      throw new Error("Invalid lesson store file");
    }

    if (process.platform !== "win32") fchmodSync(fd, 0o600);
  } finally {
    closeSync(fd);
  }
};

const verifyIndex = (db: Database) => {
  const table = db.query<{ type: string }, []>("PRAGMA main.table_list(lesson_fts)").get();

  const setting = db
    .query<{ v: number }, []>("SELECT v FROM lesson_fts_config WHERE k = 'secure-delete'")
    .get();

  if (table?.type !== "virtual" || setting?.v !== 1)
    throw new Error("Lesson search must use FTS5 secure-delete");
  // An older SQLite may read the configuration without supporting the FTS5 command.
  db.exec("INSERT INTO lesson_fts(lesson_fts, rank) VALUES ('secure-delete', 1)");
};

/** Rows from before v4 have no time: their 24 hours start as the store opens, whatever writes follow. */
const startWindows = (db: Database, now: number) =>
  db.query("UPDATE requests SET saved_at = ? WHERE saved_at IS NULL").run(now);

const migrate = (db: Database) => {
  const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version;

  if (version === undefined || version > 4) throw new Error("Unsupported lesson store version");

  if (version === 0) db.exec(schema);

  if (version < 2) db.exec(addApprovalTurn);

  if (version < 3) db.exec(addRequestWorkspace);

  if (version < 4) db.exec(addRequestAge);

  verifyIndex(db);
};

export const openLessonDatabase = (root: string, now: number): Database => {
  const path = lessonStorePath(root);
  privateDirectory(lessonStoreDirectory(root));
  privateFile(path);
  const db = new Database(path, { create: false, strict: true });

  try {
    db.exec("PRAGMA busy_timeout = 50; PRAGMA secure_delete = ON; PRAGMA temp_store = MEMORY;");
    db.transaction(() => {
      migrate(db);
      startWindows(db, now);
    }).immediate();

    return db;
  } catch (cause) {
    db.close();
    throw cause;
  }
};

export const existingLessonDatabase = (root: string): boolean =>
  lstatSync(lessonStorePath(root), { throwIfNoEntry: false }) !== undefined;
