/**
 * Which files under a secret store this Daemon wrote (ADR 0089): `<root>/index.json`, saved before a
 * secret's own file. Any agent can put a file in the store, so on start only a listed one whose
 * content is what was written becomes a live secret again.
 */
import { createHmac, randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Option, Schema } from "effect";
import {
  createPrivateDirectory,
  setPrivateDacl,
  writePrivateFile,
} from "../platform/windowsNative.ts";

export const INDEX_FILE = "index.json";

/** The index, or a temporary file its own write left: `index.json.tmp`, `index.json.<16 hex>`. */
export const isIndexFile = (name: string) => /^index\.json(?:\.tmp|\.[0-9a-f]{16})?$/.test(name);

/** A file's content as the index keeps it: enough to know it again, not to read it. */
const Mark = Schema.Struct({ salt: Schema.String, digest: Schema.String });

const Saved = Schema.fromJsonString(Schema.Struct({ files: Schema.Record(Schema.String, Mark) }));

const decodeSaved = Schema.decodeUnknownOption(Saved);

const encodeSaved = Schema.encodeSync(Saved);

const digestOf = (value: string, salt: string) =>
  createHmac("sha256", salt).update(value).digest("hex");

/** `<session segment>/<name>`, the same on every platform. */
const keyOf = (path: string) => `${basename(dirname(path))}/${basename(path)}`;

/** Creates `path` for this user alone, or makes it so. */
export const privateDirectory = async (path: string) => {
  if (process.platform !== "win32") {
    await mkdir(path, { recursive: true, mode: 0o700 });
    await chmod(path, 0o700);

    return;
  }

  await mkdir(dirname(path), { recursive: true });

  if (!createPrivateDirectory(path) && !setPrivateDacl(path, "directory"))
    throw new Error("could not protect a secret directory");
};

/** Writes `path` whole or not at all, for this user alone; a crash may leave `<path>.tmp`. */
export const writePrivately = async (path: string, value: string) => {
  if (process.platform === "win32") {
    writePrivateFile(path, value);

    return;
  }

  const temporary = `${path}.tmp`;
  await rm(temporary, { force: true });
  await writeFile(temporary, value, { mode: 0o600, flag: "wx" });
  await rename(temporary, path);
};

export interface WrittenIndex {
  /** False on the first start with an index, when the store may hold files from before it. */
  readonly found: boolean;
  /** Whether `path` was written by this store, and whether `value` is what was written. */
  readonly knows: (path: string) => boolean;
  readonly matches: (path: string, value: string) => boolean;
  readonly add: (path: string, value: string) => void;
  readonly remove: (path: string) => void;
  /** Forgets every file `keep` refuses. */
  readonly prune: (keep: (path: string) => boolean) => void;
  /** Saves what changed since the last save; does nothing when nothing did. */
  readonly save: () => Promise<void>;
}

const textOf = async (path: string) => {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
};

const namesOf = async (dir: string) => {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
};

/** Removes a file or link; a directory put in its place isn't the store's to empty. */
const removeFile = async (path: string) => {
  try {
    await rm(path, { force: true });
  } catch {
    // The next save fails if it is in the way, and says so.
  }
};

/** The index of the store at `root`; one that can't be read counts as none. */
export const openWrittenIndex = async (root: string): Promise<WrittenIndex> => {
  const file = join(root, INDEX_FILE);
  const saved = decodeSaved(await textOf(file));

  const marks = new Map(
    Option.match(saved, { onNone: () => [], onSome: ({ files }) => Object.entries(files) })
  );

  let changed = Option.isNone(saved);

  for (const name of await namesOf(root))
    if (name !== INDEX_FILE && isIndexFile(name)) await removeFile(join(root, name));

  const forget = (key: string) => {
    if (marks.delete(key)) changed = true;
  };

  return {
    found: Option.isSome(saved),
    knows: (path) => marks.has(keyOf(path)),
    matches: (path, value) => {
      const mark = marks.get(keyOf(path));

      return mark !== undefined && digestOf(value, mark.salt) === mark.digest;
    },
    add: (path, value) => {
      const salt = randomBytes(16).toString("hex");
      marks.set(keyOf(path), { salt, digest: digestOf(value, salt) });
      changed = true;
    },
    remove: (path) => forget(keyOf(path)),
    prune: (keep) => {
      for (const key of marks.keys()) if (!keep(join(root, key))) forget(key);
    },
    save: async () => {
      if (!changed) return;
      await privateDirectory(root);
      await writePrivately(file, encodeSaved({ files: Object.fromEntries(marks) }));
      changed = false;
    },
  };
};
