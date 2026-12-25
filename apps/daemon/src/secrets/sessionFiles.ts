/**
 * The files a Secret Request's value lands in (ADR 0089): one per secret under
 * `<root>/<sessionId>/`, private by POSIX modes or Windows DACLs, deleted after `ttlMs`
 * by one timer per live secret (and a sweep on start), so an idle Daemon never wakes.
 */
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, type Stats } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  createPrivateDirectory,
  setPrivateDacl,
  writePrivateFile,
} from "../platform/windowsNative.ts";
import { SECRET_MAX_BYTES, SECRET_TTL_MS, SessionId, TurnItem } from "@polaris/protocol";
import { Duration, Effect, Exit, identity, Option, Redacted, Schema, Semaphore } from "effect";
import { rewriteCallOutput } from "../cli/mcpGateway/callFrames.ts";
import {
  type Json,
  type JsonObject,
  REDACTED,
  redactDeep,
  redactValid,
  type StreamRedactor,
  streamRedactor,
  type TextRedaction,
} from "./redaction.ts";
import { registerLiveRedaction } from "./liveRedaction.ts";

export class SessionSecretError extends Schema.TaggedError<SessionSecretError>()(
  "SessionSecretError",
  { message: Schema.String }
) {}

export { REDACTED };

export interface SessionSecretFiles {
  /** A fresh path for a secret of this session; nothing is written yet. */
  readonly reserve: (sessionId: SessionId) => string;
  readonly write: (
    sessionId: SessionId,
    path: string,
    value: Redacted.Redacted<string>
  ) => Effect.Effect<void, SessionSecretError>;
  /** Deletes one secret, written or not; on failure it stays redacted, logged and retried. */
  readonly discard: (path: string) => Effect.Effect<void>;
  /** Deletes every secret of the session (it was archived or removed); failures as in discard. */
  readonly forget: (sessionId: SessionId) => Effect.Effect<void>;
  /**
   * `item` with every live secret on the Host replaced by `[secret]`, in every field. Any agent
   * running as this user could read another session's file, so redaction isn't per session.
   */
  readonly redact: (item: TurnItem) => TurnItem;
  readonly redactText: (text: string) => string;
  /** `redactText` as it is now, for text known only later: a secret may stop being live by then. */
  readonly redactorNow: () => (text: string) => string;
  /** Redaction for streamed deltas, keyed by stream, so a secret split across chunks is caught. */
  readonly deltas: StreamRedactor;
}

const decodeItem = Schema.decodeUnknownSync(TurnItem);

const decodesAsItem = (candidate: Json) =>
  Exit.isSuccess(Schema.decodeUnknownExit(TurnItem)(candidate));

const decodeCalls = Schema.decodeUnknownOption(
  Schema.Struct({ calls: Schema.NonEmptyArray(Schema.Struct({ tool: Schema.String })) })
);

const decodeJson = Schema.decodeUnknownOption(Schema.Json);

const same = (a: Json, b: Json) => JSON.stringify(a) === JSON.stringify(b);

/**
 * `redacted`, with a gateway `call` result's frames kept readable: each text block of `item`
 * redacted on its own and the lengths rewritten. Kept only if `text` finds nothing more in it.
 */
const reframed = (item: TurnItem, redacted: TurnItem, text: (s: string) => string) => {
  if (!TurnItem.guards.ToolCall(item) || !TurnItem.guards.ToolCall(redacted)) return redacted;

  const calls = decodeCalls(item.input);
  const output = decodeJson(item.output);

  if (Option.isNone(calls) || Option.isNone(output)) return redacted;
  const tools = calls.value.calls.map(({ tool }) => tool);
  const framed = rewriteCallOutput(tools, output.value, text);

  return framed === null || !same(redactDeep(framed, text), framed)
    ? redacted
    : TurnItem.cases.ToolCall.make({ ...redacted, output: framed });
};

/**
 * `item` with each field redacted on its own: numbers in one field say nothing of another's text, so
 * the ids that link items change only where they hold a secret themselves.
 */
const redactFields = (item: JsonObject, text: (s: string) => string) => {
  let current = item;

  for (const [key, value] of Object.entries(item)) {
    const withField = (field: Json): JsonObject => ({ ...current, [key]: field });

    current = withField(redactValid(value, text, (field) => decodesAsItem(withField(field))));
  }

  return current;
};

const failed = (message: string) => (cause: unknown) =>
  new SessionSecretError({
    message: `${message}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

/** One path segment per session whatever its id holds ("..", "/"): the id's UTF-8 bytes in hex. */
const segmentOf = (sessionId: SessionId) => Buffer.from(sessionId, "utf8").toString("hex");

const sessionOf = (segment: string): SessionId | null =>
  /^(?:[0-9a-f]{2})+$/.test(segment)
    ? SessionId.make(Buffer.from(segment, "hex").toString("utf8"))
    : null;

const sessionDirectory = (path: string) =>
  rm(path, { force: true, recursive: true, maxRetries: 3 });

/** Deletes one secret file, or a link in its place; a directory put there isn't ours to empty. */
const secretFile = async (path: string) => {
  const info = await lstat(path).catch(() => null);

  if (info?.isDirectory() !== true) await rm(path, { force: true, maxRetries: 3 });
};

const remove = (path: string, how: (path: string) => Promise<void>) =>
  Effect.tryPromise({ try: () => how(path), catch: failed("could not delete the secret") });

/** The names `reserve` makes, and the temporary files `write` and `writePrivateFile` (Windows) rename. */
const SECRET_FILE = /^[0-9a-f]{32}(?<temporary>\.tmp|\.[0-9a-f]{16})?$/;

/** The longest wait between retries of a failed delete. */
const MAX_RETRY_MS = 10 * 60 * 1000;

/** Whether only this user may read it, as the store makes everything; Windows has no such modes. */
const isPrivate = (info: Stats) => process.platform === "win32" || (info.mode & 0o077) === 0;

const lstatOrNull = (path: string) => Effect.promise(() => lstat(path).catch(() => null));

const namesIn = (dir: string) => Effect.promise(() => readdir(dir).catch(() => []));

/** Something in the store Polaris didn't put there: a link is removed, never followed; the rest stays. */
const leaveUnknown = (path: string, isLink: boolean) =>
  isLink
    ? Effect.promise(() => unlink(path).catch(() => undefined))
    : Effect.logWarning("The secret store holds something Polaris didn't write; it is left alone", {
        path,
      });

/**
 * Which files this Daemon wrote: any agent can put a file in the store, so on start only one listed
 * here, with the content that was written, becomes a live secret again.
 */
const INDEX_FILE = "index.json";

/** The index, or a temporary file its own write left: `index.json.tmp`, `index.json.<16 hex>`. */
const isIndexFile = (name: string) => /^index\.json(?:\.tmp|\.[0-9a-f]{16})?$/.test(name);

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
const privateDirectory = async (path: string) => {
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
const writePrivately = async (path: string, value: string) => {
  if (process.platform === "win32") {
    writePrivateFile(path, value);

    return;
  }

  const temporary = `${path}.tmp`;
  await rm(temporary, { force: true });
  await writeFile(temporary, value, { mode: 0o600, flag: "wx" });
  await rename(temporary, path);
};

interface WrittenIndex {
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
const openWrittenIndex = async (root: string): Promise<WrittenIndex> => {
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

/** The store, swept and with its timers armed; timers end with the scope. */
export const sessionSecretFiles = Effect.fn("sessionSecretFiles")(function* (
  root: string,
  options: {
    readonly ttlMs?: number;
    readonly now?: () => number;
    /** The first wait before a failed delete is tried again; it doubles each time. */
    readonly retryMs?: number;
  } = {}
) {
  const ttlMs = options.ttlMs ?? SECRET_TTL_MS;
  const retryMs = options.retryMs ?? 1000;
  const now = options.now ?? Date.now;
  const scope = yield* Effect.scope;
  /** Live values by session, then by path. */
  const live = new Map<SessionId, Map<string, string>>();
  /** Writes, discards and forgets run one at a time, so none removes what another is writing. */
  const lock = Semaphore.makeUnsafe(1);
  const serial = lock.withPermits(1);

  const index = yield* Effect.promise(() => openWrittenIndex(root));

  /** Saves the index after a delete; a file it still lists is gone, so failing changes nothing. */
  const saveIndex = Effect.tryPromise({
    try: () => index.save(),
    catch: failed("could not save the index of the secret store"),
  }).pipe(
    Effect.catchTag("SessionSecretError", (error) => Effect.logWarning(error.message, { root }))
  );

  const drop = (sessionId: SessionId, path: string) => {
    const paths = live.get(sessionId);
    paths?.delete(path);

    if (paths?.size === 0) live.delete(sessionId);
  };

  /**
   * Deletes `path`, then `forget`s its values. A failed delete is logged and retried with backoff,
   * and its values stay live, so they are still redacted while the plaintext remains on disk.
   */
  const removeThen = (
    path: string,
    how: (path: string) => Promise<void>,
    forget: () => void,
    again: (attempt: number) => Effect.Effect<void>,
    attempt: number
  ): Effect.Effect<void> =>
    remove(path, how).pipe(
      Effect.andThen(Effect.sync(forget)),
      Effect.andThen(saveIndex),
      Effect.catchTag("SessionSecretError", (error) =>
        Effect.logError("A secret file couldn't be deleted; it stays redacted until it is", {
          path,
          error: error.message,
        }).pipe(
          Effect.andThen(
            Effect.sleep(Duration.millis(Math.min(retryMs * 2 ** attempt, MAX_RETRY_MS))).pipe(
              Effect.andThen(again(attempt + 1)),
              Effect.forkIn(scope)
            )
          ),
          Effect.asVoid
        )
      )
    );

  const discardAttempt = (path: string, attempt: number): Effect.Effect<void> =>
    serial(
      Effect.suspend(() =>
        removeThen(
          path,
          secretFile,
          () => {
            index.remove(path);

            for (const [sessionId, paths] of live) if (paths.has(path)) drop(sessionId, path);
          },
          (next) => discardAttempt(path, next),
          attempt
        )
      )
    );

  const discard = (path: string) => discardAttempt(path, 0);

  const forgetAttempt = (sessionId: SessionId, attempt: number): Effect.Effect<void> =>
    serial(
      Effect.suspend(() =>
        removeThen(
          join(root, segmentOf(sessionId)),
          sessionDirectory,
          () => {
            index.prune((path) => dirname(path) !== join(root, segmentOf(sessionId)));
            live.delete(sessionId);
          },
          (next) => forgetAttempt(sessionId, next),
          attempt
        )
      )
    );

  const track = (sessionId: SessionId, path: string, value: string) => {
    const paths = live.get(sessionId) ?? new Map<string, string>();
    paths.set(path, value);
    live.set(sessionId, paths);
  };

  const arm = (sessionId: SessionId, path: string, value: string, remainingMs: number) =>
    Effect.suspend(() => {
      track(sessionId, path, value);

      return Effect.sleep(Duration.millis(Math.max(0, remainingMs))).pipe(
        Effect.andThen(discard(path)),
        Effect.forkIn(scope),
        Effect.asVoid
      );
    });

  /** Whether a file with a name of the store's is its own: listed, or from before there was a list. */
  const isOwn = (path: string, info: Stats, dirInfo: Stats) =>
    index.found ? index.knows(path) : isPrivate(info) && isPrivate(dirInfo);

  /**
   * One file found on start. An expired, partly written or rewritten one is deleted before start-up
   * returns; if that fails it stays redacted and is retried. A live one is re-armed.
   */
  const sweepFile = (sessionId: SessionId, dir: string, dirInfo: Stats, file: string) =>
    Effect.gen(function* () {
      const path = join(dir, file);
      const info = yield* lstatOrNull(path);

      if (info === null) return;

      const temporary = SECRET_FILE.exec(file)?.groups?.temporary ?? "";
      const written = path.slice(0, path.length - temporary.length);

      // Any agent can write here, so only a file `write` made is read or deleted.
      if (
        !info.isFile() ||
        !SECRET_FILE.test(file) ||
        info.size > SECRET_MAX_BYTES ||
        !isOwn(written, info, dirInfo)
      )
        return yield* leaveUnknown(path, info.isSymbolicLink());

      const expires = info.mtimeMs + ttlMs - now();
      const remaining = temporary === "" ? Math.min(ttlMs, expires) : 0;
      const value = yield* Effect.promise(() => readFile(path, "utf8").catch(() => null));

      if (value === null) return yield* discard(path);

      if (index.found && temporary === "" && !index.matches(path, value)) {
        yield* Effect.logWarning("A secret file no longer holds what was written; it is deleted", {
          path,
        });

        return yield* discard(path);
      }

      if (remaining > 0) {
        if (!index.found) index.add(path, value);

        return yield* arm(sessionId, path, value, remaining);
      }

      track(sessionId, path, value);
      yield* discard(path);
    });

  // Sweep: delete what expired while the Daemon was down; re-arm the rest.
  for (const name of yield* namesIn(root)) {
    if (isIndexFile(name)) continue;
    const sessionId = sessionOf(name);
    const dir = join(root, name);
    const info = yield* lstatOrNull(dir);

    if (info === null) continue;

    if (sessionId === null || !info.isDirectory()) {
      yield* leaveUnknown(dir, info.isSymbolicLink());
      continue;
    }

    for (const file of yield* namesIn(dir)) yield* sweepFile(sessionId, dir, info, file);
  }

  // Saved on the first start too: from then on a file not listed isn't the store's.
  yield* serial(
    Effect.suspend(() => {
      index.prune((path) => existsSync(path));

      return saveIndex;
    })
  );

  /** The redaction for the live secrets, rebuilt only when they change. */
  let cachedKey = "[]";
  let cached: TextRedaction | null = null;

  const redaction = () => {
    const secrets = [...live.values()].flatMap((paths) => [...paths.values()]);

    const key = JSON.stringify(secrets);

    if (key !== cachedKey) {
      // SAFETY: this literal resolves to the bundled module typed below.
      // oxlint-disable-next-line typescript/no-require-imports -- Redaction is synchronous; a Daemon that never has a secret doesn't load it.
      const module = require("./sessionRedaction.ts") as typeof import("./sessionRedaction.ts");
      cachedKey = key;
      cached = module.sessionRedaction(secrets);
    }

    return cached;
  };

  yield* registerLiveRedaction(redaction);

  const files: SessionSecretFiles = {
    reserve: (sessionId) => join(root, segmentOf(sessionId), randomBytes(16).toString("hex")),
    write: (sessionId, path, value) =>
      Effect.tryPromise({
        try: async () => {
          await privateDirectory(root);
          await privateDirectory(join(root, segmentOf(sessionId)));
          // Listed first, so whatever a crash leaves of the file is known as the store's.
          index.add(path, Redacted.value(value));
          await index.save();
          await writePrivately(path, Redacted.value(value));
        },
        catch: failed("could not save the secret"),
      }).pipe(Effect.andThen(arm(sessionId, path, Redacted.value(value), ttlMs)), serial),
    discard,
    forget: (sessionId) => forgetAttempt(sessionId, 0),
    redact: (item) => {
      const text = redaction()?.text;

      if (text === undefined) return item;
      // SAFETY: a TurnItem is a struct of plain JSON data, so JSON.parse of it yields a JsonObject.
      const plain = JSON.parse(JSON.stringify(item)) as JsonObject;
      const redacted = redactFields(plain, text);

      return same(redacted, plain) ? item : reframed(item, decodeItem(redacted), text);
    },
    redactText: (text) => redaction()?.text(text) ?? text,
    redactorNow: () => redaction()?.text ?? identity,
    deltas: streamRedactor(redaction),
  };

  return files;
});
