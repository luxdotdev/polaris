import { readGroup, writeGroup, subscribeSettings, storeForLegacy } from "../settings/index.ts";
/**
 * Staged attachments: bytes a Client sends with a Turn, written on the Host so
 * the Harness can read them by path.
 *
 * Layout under `paths().staging` (`~/.polaris/staging`):
 *
 *   <session>/<attachment id>/<safe name>        the bytes (`hostPath`)
 *   <session>/<attachment id>/.meta.json         id, name, mime type, size, Workspace, time
 *   _pending/<workspace>/<attachment id>/…       staged before the Agent Session exists
 *
 * Cleanup policy (Settings; default "on-archive", overridable per Workspace):
 *   on-archive   delete a session's attachments when it is Archived
 *   after-days   delete attachments N days after they were staged (periodic sweeper)
 *   never        keep them until "clear now"
 * `_pending` attachments never see an archive, so under "on-archive" the
 * sweeper deletes them after `PENDING_MAX_AGE_DAYS`.
 *
 * Uploads are written to disk as their chunks arrive (a hidden `.partial`
 * file beside the final one, renamed into place when complete), so staging
 * holds a few chunks in memory whatever the size, and at most `maxBytes`.
 */
import { randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  Attachment,
  AttachmentCleanup,
  AttachmentId,
  type SessionId,
  type WorkspaceId,
} from "@polaris/protocol";
import { Context, Effect, Layer, Schema, Stream } from "effect";
import { paths } from "../paths.ts";
import { AttachmentStore, ServiceError } from "../services.ts";
import { imageSize } from "./imageSize.ts";

const CleanupPolicy = AttachmentCleanup;

export type CleanupPolicy = AttachmentCleanup;

export interface AttachmentSettings {
  readonly default: CleanupPolicy;
  /** Per-Workspace overrides of `default`. */
  readonly workspaces: Readonly<Record<string, CleanupPolicy>>;
}

export const defaultAttachmentSettings: AttachmentSettings = {
  default: { kind: "on-archive" },
  workspaces: {},
};

/** Unsessioned attachments older than this are swept under the "on-archive" policy. */
export const PENDING_MAX_AGE_DAYS = 7;

/** Largest attachment `stage` accepts by default (the Wire's own per-blob limit). */
export const MAX_ATTACHMENT_BYTES = 512 * 1024 * 1024;

const PENDING_DIR = "_pending";

const META_FILE = ".meta.json";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface AttachmentUsage {
  /** Bytes of staged attachments on this Host. */
  readonly bytes: number;
  readonly files: number;
}

/** Settings-page operations on the store. Implemented alongside `AttachmentStore`. */
export class AttachmentMaintenance extends Context.Service<
  AttachmentMaintenance,
  {
    readonly settings: Effect.Effect<AttachmentSettings>;
    readonly setSettings: (settings: AttachmentSettings) => Effect.Effect<void, ServiceError>;
    readonly usage: Effect.Effect<AttachmentUsage, ServiceError>;
    /** `usage` split by Workspace id; Workspaces with nothing staged are left out. */
    readonly usageByWorkspace: Effect.Effect<
      Readonly<Record<string, AttachmentUsage>>,
      ServiceError
    >;
    /** Deletes staged attachments now: all of them, or one Workspace's. */
    readonly clearNow: (options?: {
      readonly workspaceId?: WorkspaceId;
    }) => Effect.Effect<AttachmentUsage, ServiceError>;
    /** Applies the "after-days" (and pending) policy now; the periodic sweeper calls this. */
    readonly sweep: Effect.Effect<number, ServiceError>;
  }
>()("polaris/daemon/attachments/AttachmentMaintenance") {}

const Meta = Schema.Struct({
  id: AttachmentId,
  name: Schema.String,
  mimeType: Schema.String,
  size: Schema.Number,
  hostPath: Schema.String,
  sessionId: Schema.NullOr(Schema.String),
  workspaceId: Schema.String,
  /** Epoch milliseconds. */
  stagedAt: Schema.Number,
  /** An image's pixel size; absent before it was recorded, or for other files. */
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
});

type Meta = typeof Meta.Type;

const decodeMeta = Schema.decodeUnknownSync(Schema.fromJsonString(Meta));

const MAX_NAME_LENGTH = 120;

const hasErrnoCode = Schema.is(Schema.Struct({ code: Schema.String }));

/**
 * A file name that is safe on every Host: no directories, no control or
 * reserved characters, no leading dots, at most 120 characters (keeping the
 * extension).
 */
export const safeFileName = (name: string): string => {
  const base = name.split(/[/\\]/).pop() ?? "";

  let safe = Array.from(base, (c) => {
    const code = c.charCodeAt(0);

    return code < 0x20 || code === 0x7f || ':*?"<>|'.includes(c) ? "_" : c;
  })
    .join("")
    .replace(/^[.\s]+/, "")
    .trim();

  if (safe.length > MAX_NAME_LENGTH) {
    const dot = safe.lastIndexOf(".");
    const ext = dot > 0 && safe.length - dot <= 16 ? safe.slice(dot) : "";
    // Cut by code point so a surrogate pair is never split, then trim what the cut exposed.
    safe = (
      takeCodeUnits(safe.slice(0, safe.length - ext.length), MAX_NAME_LENGTH - ext.length) + ext
    ).trimEnd();
  }

  return safe === "" ? "attachment" : safe;
};

/** The longest prefix of `s` made of whole code points and at most `max` UTF-16 code units. */
const takeCodeUnits = (s: string, max: number): string => {
  let out = "";

  for (const c of s) {
    if (out.length + c.length > max) break;
    out += c;
  }

  return out;
};

/**
 * A single path segment derived from an id (ids are opaque strings), one-to-one:
 * `[A-Za-z0-9._-]` stay, anything else (and a leading dot or `_`) becomes `%XX` per UTF-8 byte.
 * Leading `_` names (like `_pending`) stay reserved for the store's own folders.
 */
const segment = (id: string): string => {
  if (id === "") return "%";

  let out = "";

  for (const c of id) {
    const keep = /^[A-Za-z0-9-]$/.test(c) || ((c === "." || c === "_") && out !== "");

    out += keep
      ? c
      : Array.from(
          new TextEncoder().encode(c),
          (b) => `%${b.toString(16).toUpperCase().padStart(2, "0")}`
        ).join("");
  }

  return out;
};

/** The segment before ENG-1467, which mapped distinct ids to one folder; still read on archive. */
const legacySegment = (id: string): string => {
  const safe = id.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_");

  return safe === "" ? "_" : safe;
};

const toServiceError = (message: string) => (cause: unknown) =>
  new ServiceError({
    service: "AttachmentStore",
    message: `${message}: ${cause instanceof Error ? cause.message : String(cause)}`,
    cause,
  });

const toAttachment = (meta: Meta) =>
  new Attachment({
    id: meta.id,
    name: meta.name,
    mimeType: meta.mimeType,
    size: meta.size,
    hostPath: meta.hostPath,
    width: meta.width ?? null,
    height: meta.height ?? null,
  });

/** Enough of the file for any header `imageSize` reads (a JPEG's EXIF comes first). */
const HEADER_BYTES = 256 * 1024;

/** An image's size from its header on disk; null when unreadable or not an image it knows. */
const sizeOf = (path: string) =>
  Effect.promise(async () => {
    const head = await Bun.file(path)
      .slice(0, HEADER_BYTES)
      .bytes()
      .catch(() => null);

    return head === null ? null : imageSize(head);
  });

const nodeDirectories = { mkdir, readdir, rmdir };

const isEnoent = (cause: unknown) => hasErrnoCode(cause) && cause.code === "ENOENT";

const listDirsVia =
  (read: typeof readdir) =>
  async (dir: string): Promise<Array<string>> => {
    try {
      const entries = await read(dir, { withFileTypes: true });

      return entries.filter((e) => e.isDirectory()).map((e) => join(dir, e.name));
    } catch (cause) {
      if (isEnoent(cause)) return [];
      throw cause;
    }
  };

export interface AttachmentStoreOptions {
  /** Staging root; defaults to `paths().staging`. */
  readonly root?: string;
  /** Where settings persist; defaults to `~/.polaris/attachment-settings.json`. */
  readonly settingsPath?: string;
  /** How often the sweeper runs (default hourly). */
  readonly sweepMs?: number;
  /** Largest attachment accepted (default `MAX_ATTACHMENT_BYTES`). */
  readonly maxBytes?: number;
  /** Clock, for tests. */
  readonly now?: () => number;
  /** The directory calls a removal can race, which a test pauses between. */
  readonly directories?: Pick<typeof import("node:fs/promises"), "mkdir" | "readdir" | "rmdir">;
}

export const makeAttachmentStore = (options: AttachmentStoreOptions = {}) =>
  Effect.gen(function* () {
    const root = options.root ?? paths().staging;
    const settingsPath = options.settingsPath ?? join(paths().root, "attachment-settings.json");
    const now = options.now ?? Date.now;
    const { mkdir, readdir, rmdir } = options.directories ?? nodeDirectories;
    const listDirs = listDirsVia(readdir);
    const maxBytes = options.maxBytes ?? MAX_ATTACHMENT_BYTES;

    const tooLarge = (name: string) =>
      new ServiceError({
        service: "AttachmentStore",
        message: `staging ${name}: larger than ${maxBytes} bytes`,
      });

    /** Writes `content` to `path` (created 0600) chunk by chunk; returns the size. */
    const writeChunks = (
      path: string,
      name: string,
      content: Stream.Stream<Uint8Array, ServiceError>
    ) =>
      Effect.acquireUseRelease(
        Effect.tryPromise({
          try: () => open(path, "wx", 0o600),
          catch: toServiceError(`staging ${name}`),
        }),
        (file) => {
          let size = 0;

          // Everything that arrived since the last write goes out in one writev.
          return Stream.runForEachArray(content, (chunks) => {
            let batch = 0;

            for (const chunk of chunks) batch += chunk.byteLength;
            size += batch;

            if (size > maxBytes) return Effect.fail(tooLarge(name));

            return Effect.tryPromise({
              try: async () => {
                let written = (await file.writev(chunks)).bytesWritten;

                if (written === batch) return;

                // A short write: finish chunk by chunk.
                for (const chunk of chunks) {
                  if (written >= chunk.byteLength) {
                    written -= chunk.byteLength;
                    continue;
                  }

                  for (let at = written; at < chunk.byteLength;) {
                    at += (await file.write(chunk, at)).bytesWritten;
                  }

                  written = 0;
                }
              },
              catch: toServiceError(`staging ${name}`),
            });
          }).pipe(Effect.map(() => size));
        },
        (file) => Effect.promise(() => file.close())
      );

    let settings = readGroup(settingsPath, "attachments");

    const stopSettings = subscribeSettings(storeForLegacy(settingsPath), (keys) => {
      if (keys.some((key) => key.startsWith("attachments.")))
        settings = readGroup(settingsPath, "attachments");
    });

    yield* Effect.addFinalizer(() => Effect.sync(stopSettings));

    const policyFor = (workspaceId: string): CleanupPolicy =>
      settings.workspaces[workspaceId] ?? settings.default;

    /** Attachment directories whose `stage` has not finished; cleanup leaves them alone. */
    const inFlight = new Set<string>();

    let dirLock: Promise<unknown> = Promise.resolve();

    /** Runs `f` alone among creating attachment directories and pruning their empty owners. */
    const withDirLock = <A>(f: () => Promise<A>): Promise<A> => {
      const next = dirLock.then(f);
      dirLock = next.catch(function ignoreDirLockFailure() {});

      return next;
    };

    const settled = (dirs: ReadonlyArray<string>) => dirs.filter((dir) => !inFlight.has(dir));

    /** Directory of every staged attachment (`…/<attachment id>`), by owner directory. */
    const attachmentDirs = async (): Promise<Array<string>> => {
      const owners = await listDirs(root);
      const dirs: Array<string> = [];

      for (const owner of owners) {
        if (owner === join(root, PENDING_DIR)) {
          for (const workspace of await listDirs(owner)) dirs.push(...(await listDirs(workspace)));
        } else {
          dirs.push(...(await listDirs(owner)));
        }
      }

      return settled(dirs);
    };

    const readMeta = async (dir: string): Promise<Meta | null> => {
      try {
        return decodeMeta(await readFile(join(dir, META_FILE), "utf8"));
      } catch {
        return null;
      }
    };

    const allMetas = async () => {
      const out: Array<{ dir: string; meta: Meta }> = [];

      for (const dir of await attachmentDirs()) {
        const meta = await readMeta(dir);

        if (meta !== null) out.push({ dir, meta });
      }

      return out;
    };

    /** Removes an attachment directory and its owner directories once empty. */
    /** Removals under way; a second removal of the same folder joins the first. */
    const removing = new Map<string, Promise<void>>();

    const removeAttachmentDir = (dir: string): Promise<void> => {
      const pending = removing.get(dir);

      if (pending !== undefined) return pending;

      const removal = removeAndPrune(dir).finally(function forgetRemoval() {
        removing.delete(dir);
      });

      removing.set(dir, removal);

      return removal;
    };

    const removeAndPrune = async (dir: string) => {
      await rm(dir, { recursive: true, force: true });

      // rmdir refuses a directory that is not empty, and the lock keeps a stage from creating
      // its directory between the check and the removal.
      await withDirLock(async () => {
        for (let parent = join(dir, ".."); parent.startsWith(root) && parent !== root;) {
          const removed = await rmdir(parent).then(
            function removedEmptyOwner() {
              return true;
            },
            function ownerNotEmpty() {
              return false;
            }
          );

          if (!removed) return;
          parent = join(parent, "..");
        }
      });
    };

    const stage = Effect.fn("AttachmentStore.stage")(function* (input: {
      readonly sessionId: SessionId | null;
      readonly workspaceId: WorkspaceId;
      readonly name: string;
      readonly mimeType: string;
      readonly bytes: Uint8Array | Stream.Stream<Uint8Array, ServiceError>;
    }) {
      const id = AttachmentId.make(randomUUID());

      const owner =
        input.sessionId === null
          ? join(root, PENDING_DIR, segment(input.workspaceId))
          : join(root, segment(input.sessionId));

      const dir = join(owner, id);
      const hostPath = join(dir, safeFileName(input.name));
      const partial = join(dir, ".partial");
      const failed = toServiceError(`staging ${input.name}`);
      const content = input.bytes;

      if (content instanceof Uint8Array && content.byteLength > maxBytes) {
        return yield* tooLarge(input.name);
      }

      inFlight.add(dir);

      return yield* Effect.gen(function* () {
        const size = yield* Effect.gen(function* () {
          yield* Effect.tryPromise({
            try: () => withDirLock(() => mkdir(dir, { recursive: true, mode: 0o700 })),
            catch: failed,
          });

          const written =
            content instanceof Uint8Array
              ? yield* Effect.tryPromise({
                  try: () => writeFile(partial, content, { mode: 0o600, flag: "wx" }),
                  catch: failed,
                }).pipe(Effect.as(content.byteLength))
              : yield* writeChunks(partial, input.name, content);

          yield* Effect.tryPromise({ try: () => rename(partial, hostPath), catch: failed });

          return written;
        }).pipe(
          Effect.onError(() => Effect.promise(() => removeAttachmentDir(dir).catch(() => {})))
        );

        const dimensions = input.mimeType.startsWith("image/") ? yield* sizeOf(hostPath) : null;

        const meta: Meta = {
          id,
          name: input.name,
          mimeType: input.mimeType,
          size,
          hostPath,
          sessionId: input.sessionId,
          workspaceId: input.workspaceId,
          stagedAt: now(),
          ...dimensions,
        };

        yield* Effect.tryPromise({
          try: () => writeFile(join(dir, META_FILE), JSON.stringify(meta)),
          catch: failed,
        });

        return toAttachment(meta);
      }).pipe(Effect.ensuring(Effect.sync(() => inFlight.delete(dir))));
    });

    const get = Effect.fn("AttachmentStore.get")(function* (ids: ReadonlyArray<AttachmentId>) {
      const wanted = new Set<string>(ids);

      const metas = yield* Effect.tryPromise({
        try: allMetas,
        catch: toServiceError("listing attachments"),
      });

      const byId = new Map(metas.map(({ meta }) => [meta.id, meta]));

      // Missing (already cleaned up) attachments are left out, in request order otherwise.
      return ids.flatMap((id) => {
        const meta = wanted.has(id) ? byId.get(id) : undefined;

        return meta === undefined ? [] : [toAttachment(meta)];
      });
    });

    const onSessionArchived = Effect.fn("AttachmentStore.onSessionArchived")(function* (
      sessionId: SessionId
    ) {
      yield* Effect.tryPromise({
        try: async () => {
          const owner = join(root, segment(sessionId));
          const legacy = join(root, legacySegment(sessionId));
          const reserved = legacy === join(root, PENDING_DIR);

          // A folder may hold another id's attachments (the legacy name was shared), so match the id.
          for (const dir of settled([
            ...(await listDirs(owner)),
            ...(legacy === owner || reserved ? [] : await listDirs(legacy)),
          ])) {
            const meta = await readMeta(dir);
            const ours = meta === null ? dirname(dir) === owner : meta.sessionId === sessionId;

            if (ours && (meta === null || policyFor(meta.workspaceId).kind === "on-archive")) {
              await removeAttachmentDir(dir);
            }
          }
        },
        catch: toServiceError(`cleaning up session ${sessionId}`),
      });
    });

    const sweep = Effect.tryPromise({
      try: async () => {
        let removed = 0;

        for (const { dir, meta } of await allMetas()) {
          const policy = policyFor(meta.workspaceId);
          const ageDays = (now() - meta.stagedAt) / DAY_MS;

          const expired =
            policy.kind === "after-days"
              ? ageDays >= policy.days
              : policy.kind === "on-archive" && meta.sessionId === null
                ? ageDays >= PENDING_MAX_AGE_DAYS
                : false;

          if (expired) {
            await removeAttachmentDir(dir);
            removed++;
          }
        }

        return removed;
      },
      catch: toServiceError("sweeping attachments"),
    });

    const usageOf = async (dirs: ReadonlyArray<string>): Promise<AttachmentUsage> => {
      let bytes = 0;
      let files = 0;

      for (const dir of dirs) {
        const meta = await readMeta(dir);

        if (meta === null) continue;

        const size = await stat(meta.hostPath).then(
          (s) => s.size,
          () => null
        );

        if (size === null) continue;
        bytes += size;
        files++;
      }

      return { bytes, files };
    };

    const maintenance = AttachmentMaintenance.of({
      settings: Effect.sync(() => settings),
      setSettings: (next) =>
        Effect.try({
          try: () => writeGroup(settingsPath, "attachments", next),
          catch: toServiceError("saving attachment settings"),
        }),
      usage: Effect.tryPromise({
        try: async () => usageOf(await attachmentDirs()),
        catch: toServiceError("measuring attachments"),
      }),
      usageByWorkspace: Effect.tryPromise({
        try: async () => {
          const dirs = new Map<string, Array<string>>();

          for (const { dir, meta } of await allMetas()) {
            dirs.set(meta.workspaceId, [...(dirs.get(meta.workspaceId) ?? []), dir]);
          }

          const byWorkspace: Record<string, AttachmentUsage> = {};

          for (const [workspaceId, list] of dirs) byWorkspace[workspaceId] = await usageOf(list);

          return byWorkspace;
        },
        catch: toServiceError("measuring attachments"),
      }),
      clearNow: (clear = {}) =>
        Effect.tryPromise({
          try: async () => {
            const targets =
              clear.workspaceId === undefined
                ? await attachmentDirs()
                : (await allMetas())
                    .filter(({ meta }) => meta.workspaceId === clear.workspaceId)
                    .map(({ dir }) => dir);

            const cleared = await usageOf(targets);

            for (const dir of targets) await removeAttachmentDir(dir);

            return cleared;
          },
          catch: toServiceError("clearing attachments"),
        }),
      sweep,
    });

    // The Workspace was removed: its staged files and its override go (docs/adr/0086).
    const onWorkspaceRemoved = Effect.fn("AttachmentStore.onWorkspaceRemoved")(function* (
      workspaceId: WorkspaceId
    ) {
      yield* maintenance.clearNow({ workspaceId });

      if (settings.workspaces[workspaceId] === undefined) return;
      const { [workspaceId]: _removed, ...workspaces } = settings.workspaces;

      yield* maintenance.setSettings({ default: settings.default, workspaces });
    });

    const sweepMs = options.sweepMs ?? 60 * 60 * 1000;

    const timer = setInterval(() => {
      void Effect.runPromise(Effect.ignore(sweep));
    }, sweepMs);

    yield* Effect.addFinalizer(() => Effect.sync(() => clearInterval(timer)));

    return {
      store: AttachmentStore.of({ stage, get, onSessionArchived, onWorkspaceRemoved }),
      maintenance,
    };
  });

/** Provides `AttachmentStore` and `AttachmentMaintenance`, and runs the periodic sweeper. */
export const AttachmentStoreLive = (options: AttachmentStoreOptions = {}) =>
  Layer.effectContext(
    Effect.map(makeAttachmentStore(options), ({ store, maintenance }) =>
      Context.make(AttachmentStore, store).pipe(Context.add(AttachmentMaintenance, maintenance))
    )
  );
