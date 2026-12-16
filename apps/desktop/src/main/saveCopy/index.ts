import { randomUUID } from "node:crypto";
import { open, rename, unlink } from "node:fs/promises";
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

type Transfer = {
  input: SaveCopyInput;
  hostLabel: string;
  destination: string;
  connect: Effect.Effect<Source, "host-offline" | "read-failed">;
};

const disk = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: () => "write-failed" as const });

const run = Effect.fn("saveCopy.run")(function* (
  { input, hostLabel, destination, connect }: Transfer,
  id: string,
  events: PubSub.PubSub<SaveCopyEvent>,
  destinations: Set<string>,
  retire: () => void
) {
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
          // Rename is the commit point. Cancellation after it starts cannot undo a replacement.
          yield* Effect.uninterruptible(
            Effect.gen(function* () {
              retire();
              yield* disk(() => rename(temp, destination));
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
      const active = new Map<string, Fiber.Fiber<void>>();

      return SaveCopies.of({
        events: Stream.fromPubSub(events),
        start: Effect.fn("saveCopy.start")(function* (transfer) {
          const id = randomUUID();

          const fiber = yield* Effect.forkIn(
            run(transfer, id, events, destinations, () => active.delete(id)),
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
