import { randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { link, lstat, open, rename, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve, win32 } from "node:path";
import { Cause, Context, Effect, Exit, Fiber, Layer, Option, PubSub, Stream } from "effect";
import type { SaveCopyEvent, SaveCopyInput } from "../../shared/saveCopyContract.ts";
import { copy, type Source } from "./source.ts";

export const defaultName = ({ suggestedName, kind }: SaveCopyInput) => {
  const leaf = win32
    .basename(suggestedName)
    .replace(/[\p{Cc}\p{Cf}<>:"|?*]/gu, "")
    .trim()
    .replace(/[. ]+$/u, "");

  const name =
    leaf && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/iu.test(leaf) && Buffer.byteLength(leaf) <= 251
      ? leaf
      : "download";

  return kind === "folder" && !/\.zip$/iu.test(name) ? `${name}.zip` : name;
};

/** The file the user confirmed replacing, and its contents as far as a stat can tell (V-435). */
type Confirmed = Pick<BigIntStats, "dev" | "ino" | "size" | "mtimeNs">;

type Destination = {
  path: string;
  original: "absent" | "unavailable" | Confirmed;
};

export const snapshotDestination = async (path: string): Promise<Destination> => {
  try {
    return { path, original: await lstat(path, { bigint: true }) };
  } catch (error) {
    const absent = error instanceof Error && "code" in error && error.code === "ENOENT";

    return { path, original: absent ? "absent" : "unavailable" };
  }
};

/** Not the change time: opening a file on macOS or changing its mode moves that one too. */
const unchanged = async (path: string, original: Confirmed) => {
  const current = await lstat(path, { bigint: true });

  return (
    current.dev === original.dev &&
    current.ino === original.ino &&
    current.size === original.size &&
    current.mtimeNs === original.mtimeNs
  );
};

const replace = async (temp: string, path: string, original: Confirmed) => {
  if (!(await unchanged(path, original))) throw new Error("Destination changed");
  await rename(temp, path);
};

const reserveAndReplace = async (temp: string, path: string) => {
  const placeholder = await open(path, "wx", 0o600);

  try {
    const original = await placeholder.stat({ bigint: true });

    try {
      await replace(temp, path, original);
    } catch (error) {
      // Keep the descriptor open so cleanup cannot mistake a reused inode for our placeholder.
      if (await unchanged(path, original)) await unlink(path);
      throw error;
    }
  } finally {
    await placeholder.close();
  }
};

const commit = async (temp: string, { path, original }: Destination) => {
  if (original === "unavailable") throw new Error("Destination unavailable");

  if (original !== "absent") return replace(temp, path, original);

  try {
    await link(temp, path);
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "EPERM" || error.code === "ENOTSUP" || error.code === "ENOSYS")
    )
      return reserveAndReplace(temp, path);
    throw error;
  }

  await unlink(temp);
};

type Transfer = {
  input: SaveCopyInput;
  hostLabel: string;
  destination: Destination;
  connect: Effect.Effect<Source, "host-offline" | "read-failed">;
};

const disk = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: () => "write-failed" as const });

const run = Effect.fn("saveCopy.run")(function* (
  { input, hostLabel, destination: chosen, connect }: Transfer,
  id: string,
  events: PubSub.PubSub<SaveCopyEvent>,
  destinations: Set<string>,
  saved: Set<string>,
  retire: () => void
) {
  const destination = chosen.path;
  const temp = join(dirname(destination), `.polaris-${randomUUID()}.part`);

  let progress: SaveCopyEvent = {
    state: "saving",
    id,
    hostLabel,
    name: basename(destination),
    bytesDone: 0,
    bytesTotal: null,
  };

  const key = resolve(destination);

  if (destinations.has(key)) {
    yield* PubSub.publish<SaveCopyEvent>(events, {
      ...progress,
      state: "failed",
      error: "write-failed",
    });

    return;
  }

  destinations.add(key);
  let cleanupFailed = false;
  let last = performance.now();
  let committed = false;

  const transfer = Effect.gen(function* () {
    yield* PubSub.publish<SaveCopyEvent>(events, progress);

    if (chosen.original === "unavailable") return yield* Effect.fail("write-failed" as const);
    const source = yield* connect;
    yield* Effect.acquireUseRelease(
      disk(() => open(temp, "wx", 0o600)),
      (file) =>
        Effect.gen(function* () {
          yield* copy(source, input, (bytes, total) =>
            Effect.gen(function* () {
              yield* Effect.uninterruptible(disk(() => file.writeFile(bytes)));
              progress = {
                ...progress,
                bytesDone: progress.bytesDone + bytes.length,
                bytesTotal: total,
              };
              const now = performance.now();

              if (now - last >= 100) {
                last = now;
                yield* PubSub.publish<SaveCopyEvent>(events, progress);
              }
            })
          );
          yield* Effect.uninterruptible(disk(() => file.close()));
          // Cancellation cannot undo a commit once it starts.
          yield* Effect.uninterruptible(
            Effect.gen(function* () {
              retire();
              yield* disk(() => commit(temp, chosen));
              saved.add(destination);
              committed = true;
            })
          );
        }),
      (file) =>
        committed
          ? Effect.void
          : disk(async () => {
              try {
                await file.close();
              } finally {
                await unlink(temp);
              }
            }).pipe(
              Effect.catch(() =>
                Effect.sync(() => {
                  cleanupFailed = true;
                })
              )
            )
    );
  });

  yield* transfer.pipe(
    Effect.onExit((exit) => {
      retire();
      destinations.delete(key);

      if (cleanupFailed)
        return PubSub.publish<SaveCopyEvent>(events, {
          ...progress,
          state: "failed",
          error: "write-failed",
        });

      if (committed)
        return PubSub.publish<SaveCopyEvent>(events, {
          ...progress,
          state: "saved",
          localPath: destination,
        });

      if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause))
        return PubSub.publish<SaveCopyEvent>(events, { ...progress, state: "cancelled" });

      const error = Exit.isFailure(exit)
        ? Option.getOrElse(Cause.findErrorOption(exit.cause), () => "read-failed" as const)
        : "write-failed";

      return PubSub.publish<SaveCopyEvent>(events, { ...progress, state: "failed", error });
    }),
    Effect.ignore
  );
});

export class SaveCopies extends Context.Service<
  SaveCopies,
  {
    start: (transfer: Transfer) => Effect.Effect<string>;
    hasSaved: (path: string) => boolean;
    cancel: (id: string) => Effect.Effect<void>;
    events: Stream.Stream<SaveCopyEvent>;
  }
>()("polaris/desktop/SaveCopies") {
  static readonly layer = Layer.effect(
    SaveCopies,
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const events = yield* PubSub.unbounded<SaveCopyEvent>();
      const destinations = new Set<string>();
      const saved = new Set<string>();
      const active = new Map<string, Fiber.Fiber<void>>();

      return SaveCopies.of({
        events: Stream.fromPubSub(events),
        hasSaved: (path) => saved.has(path),
        start: Effect.fn("saveCopy.start")(function* (transfer) {
          const id = randomUUID();

          const fiber = yield* Effect.forkIn(
            run(transfer, id, events, destinations, saved, () => active.delete(id)),
            scope,
            { startImmediately: true }
          );

          if (!fiber.pollUnsafe()) active.set(id, fiber);

          return id;
        }),
        cancel: (id) =>
          Effect.suspend(() => {
            const fiber = active.get(id);

            return fiber ? Fiber.interrupt(fiber) : Effect.void;
          }),
      });
    })
  );
}
