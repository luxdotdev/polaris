import type { LiveSession } from "@polaris/client";
import type { ArchiveChunk, FileContent } from "@polaris/protocol";
import { Effect, Match, Predicate, Stream } from "effect";
import type { SaveCopyInput } from "../../shared/saveCopyContract.ts";

export interface Source {
  readonly signal?: AbortSignal;
  readonly read: (request: {
    path: string;
    offset: number;
    length: number;
  }) => Effect.Effect<{ size: number; content: FileContent }, { readonly _tag: string }>;
  readonly take: LiveSession["blobs"]["take"];
  readonly archive: (request: {
    path: string;
  }) => Stream.Stream<ArchiveChunk, { readonly _tag: string }>;
}

export const sourceOf = (session: LiveSession): Source => ({
  ...(session.signal && { signal: session.signal }),
  read: (request) => session.client["files.read"](request),
  take: session.blobs.take,
  archive: (request) => session.client["files.archive"](request),
});

const readError = (error: { readonly _tag: string }) =>
  Predicate.isTagged(error, "FileError") ? ("read-failed" as const) : ("host-offline" as const);

const windowBytes = 1024 * 1024;

type Write = (bytes: Uint8Array, total: number | null) => Effect.Effect<void, "write-failed">;

const copyFile = Effect.fn("saveCopy.file")(function* (source: Source, path: string, write: Write) {
  let offset = 0;
  let total: number | null = null;

  do {
    const { size, content } = yield* source
      .read({ path, offset, length: windowBytes })
      .pipe(Effect.mapError(readError));

    const bytes = yield* Match.value(content).pipe(
      Match.tagsExhaustive({
        Inline: ({ text }) => Effect.succeed(new TextEncoder().encode(text)),
        Blob: ({ blobId }) =>
          source
            .take(blobId)
            .pipe(
              Effect.mapError((error) =>
                error.reason === "closed" ? ("host-offline" as const) : ("read-failed" as const)
              )
            ),
      })
    );

    total ??= size;

    if (
      !Number.isSafeInteger(size) ||
      size !== total ||
      bytes.length !== Math.min(windowBytes, size - offset)
    )
      return yield* Effect.fail("read-failed" as const);
    yield* write(bytes, total);
    offset += bytes.length;
  } while (offset < total);
});

const copyArchive = Effect.fn("saveCopy.archive")(function* (
  source: Source,
  path: string,
  write: Write
) {
  let offset = 0;
  yield* source.archive({ path }).pipe(
    Stream.mapError(readError),
    Stream.runForEach(({ bytes, bytesDone }) => {
      offset += bytes.length;

      return offset === bytesDone ? write(bytes, null) : Effect.fail("read-failed" as const);
    })
  );

  if (!offset) return yield* Effect.fail("read-failed" as const);
});

const disconnected = (signal: AbortSignal) =>
  Effect.callback<never, "host-offline">((resume) => {
    const drop = () => resume(Effect.fail("host-offline"));

    if (signal.aborted) return drop();
    signal.addEventListener("abort", drop, { once: true });

    return Effect.sync(() => signal.removeEventListener("abort", drop));
  });

export const copy = (source: Source, input: SaveCopyInput, write: Write) => {
  const run = input.kind === "file" ? copyFile : copyArchive;
  const transfer = run(source, input.path, write);

  return source.signal ? Effect.raceFirst(disconnected(source.signal), transfer) : transfer;
};
