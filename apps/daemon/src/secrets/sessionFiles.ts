/**
 * The files a Secret Request's value lands in (ADR 0089): one per secret under
 * `<root>/<sessionId>/`, private by POSIX modes or Windows DACLs, deleted after `ttlMs`
 * by one timer per live secret (and a sweep on start), so an idle Daemon never wakes.
 */
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createPrivateDirectory,
  setPrivateDacl,
  writePrivateFile,
} from "../platform/windowsNative.ts";
import { SECRET_TTL_MS, SessionId, TurnItem } from "@polaris/protocol";
import { Duration, Effect, Exit, Option, Redacted, Schema, Semaphore } from "effect";
import { rewriteCallOutput } from "../cli/mcpGateway/callFrames.ts";
import {
  type Json,
  REDACTED,
  redactDeep,
  redactValid,
  type StreamRedactor,
  streamRedactor,
  type TextRedaction,
} from "./redaction.ts";
import { registerLiveRedaction } from "./liveRedaction.ts";
import { sessionRedaction } from "./sessionRedaction.ts";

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

const remove = (path: string) =>
  Effect.tryPromise({
    try: () => rm(path, { force: true, recursive: true, maxRetries: 3 }),
    catch: failed("could not delete the secret"),
  });

/** The longest wait between retries of a failed delete. */
const MAX_RETRY_MS = 10 * 60 * 1000;

const removeQuietly = (path: string) =>
  Effect.promise(() =>
    rm(path, { force: true, recursive: true, maxRetries: 3 }).catch(() => undefined)
  );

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
    forget: () => void,
    again: (attempt: number) => Effect.Effect<void>,
    attempt: number
  ): Effect.Effect<void> =>
    remove(path).pipe(
      Effect.andThen(Effect.sync(forget)),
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
          () => {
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
          () => live.delete(sessionId),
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

  /**
   * One file found on start. An expired or partly written one is deleted before start-up returns;
   * if that fails it stays redacted and is retried. A live one is re-armed.
   */
  const sweepFile = (sessionId: SessionId, dir: string, file: string) =>
    Effect.gen(function* () {
      const path = join(dir, file);
      const info = yield* Effect.promise(() => stat(path).catch(() => null));

      if (info === null || !info.isFile()) return yield* removeQuietly(path);

      const remaining = file.endsWith(".tmp") ? 0 : info.mtimeMs + ttlMs - now();
      const value = yield* Effect.promise(() => readFile(path, "utf8").catch(() => null));

      if (value === null) return yield* removeQuietly(path);

      if (remaining > 0) return yield* arm(sessionId, path, value, remaining);
      track(sessionId, path, value);
      yield* discard(path);
    });

  // Sweep: delete what expired while the Daemon was down; re-arm the rest.
  const sessions = yield* Effect.promise(() => readdir(root).catch(() => []));

  for (const name of sessions) {
    const sessionId = sessionOf(name);
    const dir = join(root, name);

    if (sessionId === null) {
      yield* removeQuietly(dir);
      continue;
    }

    const files = yield* Effect.promise(() => readdir(dir).catch(() => []));

    for (const file of files) yield* sweepFile(sessionId, dir, file);
  }

  /** The redaction for the live secrets, rebuilt only when they change. */
  let cachedKey = "[]";
  let cached: TextRedaction | null = null;

  const redaction = () => {
    const secrets = [...live.values()].flatMap((paths) => [...paths.values()]);

    const key = JSON.stringify(secrets);

    if (key !== cachedKey) {
      cachedKey = key;
      cached = sessionRedaction(secrets);
    }

    return cached;
  };

  yield* registerLiveRedaction(redaction);

  const files: SessionSecretFiles = {
    reserve: (sessionId) => join(root, segmentOf(sessionId), randomBytes(16).toString("hex")),
    write: (sessionId, path, value) =>
      Effect.tryPromise({
        try: async () => {
          const dir = join(root, segmentOf(sessionId));

          if (process.platform === "win32") {
            await mkdir(root, { recursive: true, mode: 0o700 });

            if (!setPrivateDacl(root, "directory"))
              throw new Error("could not protect secret root");

            if (!createPrivateDirectory(dir) && !setPrivateDacl(dir, "directory"))
              throw new Error("could not protect secret directory");

            writePrivateFile(path, Redacted.value(value));

            return;
          }

          await mkdir(dir, { recursive: true, mode: 0o700 });
          await chmod(root, 0o700);
          await chmod(dir, 0o700);
          const temporary = `${path}.tmp`;
          await writeFile(temporary, Redacted.value(value), { mode: 0o600, flag: "wx" });
          await rename(temporary, path);
        },
        catch: failed("could not save the secret"),
      }).pipe(Effect.andThen(arm(sessionId, path, Redacted.value(value), ttlMs)), serial),
    discard,
    forget: (sessionId) => forgetAttempt(sessionId, 0),
    redact: (item) => {
      const text = redaction()?.text;

      if (text === undefined) return item;
      // SAFETY: a TurnItem is plain JSON data, so JSON.parse of it yields Json.
      const plain = JSON.parse(JSON.stringify(item)) as Json;
      const redacted = redactValid(plain, text, decodesAsItem);

      return same(redacted, plain) ? item : reframed(item, decodeItem(redacted), text);
    },
    redactText: (text) => redaction()?.text(text) ?? text,
    deltas: streamRedactor(redaction),
  };

  return files;
});
