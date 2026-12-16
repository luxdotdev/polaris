import type { LiveSession } from "@polaris/client";
import type { ArchiveChunk, FileContent, FileEntry } from "@polaris/protocol";
import { Effect, Match, Queue, Schema, Stream } from "effect";
import { RpcClientError } from "effect/rpc/RpcClientError";
import { SocketErrorReason } from "effect/socket/Socket";
import type { SaveCopyInput } from "../../shared/saveCopyContract.ts";

export interface Source {
  readonly signal?: AbortSignal;
  readonly stat: (request: {
    path: string;
  }) => Effect.Effect<Pick<FileEntry, "kind" | "size" | "modifiedAt">, { readonly _tag: string }>;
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

export const sourceOf = (session: Pick<LiveSession, "client" | "blobs" | "signal">): Source => ({
  ...(session.signal && { signal: session.signal }),
  stat: (request) => session.client["files.stat"](request),
  read: (request) => session.client["files.read"](request),
  take: session.blobs.take,
  archive: (request) =>
    Effect.acquireRelease(
      session.client["files.archive"](request, { asQueue: true }),
      // RpcClient interrupts the request, but only shutdown releases a full queue's blocked wire reader.
      (queue) => (Queue.isEnqueue(queue) ? Queue.shutdown(queue) : Effect.void)
    ).pipe(Effect.map(Stream.fromQueue), Stream.unwrap),
});

const readError = (error: { readonly _tag: string }) =>
  error instanceof RpcClientError && Schema.is(SocketErrorReason)(error.reason)
    ? ("host-offline" as const)
    : ("read-failed" as const);

const windowBytes = 1024 * 1024;

type Write = (bytes: Uint8Array, total: number | null) => Effect.Effect<void, "write-failed">;

const copyFile = Effect.fn("saveCopy.file")(function* (source: Source, path: string, write: Write) {
  let offset = 0;
  // files.readVersioned is a capped whole-file read, not a version token for offset reads.
  const before = yield* source.stat({ path }).pipe(Effect.mapError(readError));

  if (before.kind !== "file") return yield* Effect.fail("read-failed" as const);
  const total = before.size;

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

    if (
      !Number.isSafeInteger(size) ||
      size !== total ||
      bytes.length !== Math.min(windowBytes, size - offset)
    )
      return yield* Effect.fail("read-failed" as const);
    yield* write(bytes, total);
    offset += bytes.length;
  } while (offset < total);

  const after = yield* source.stat({ path }).pipe(Effect.mapError(readError));

  if (after.kind !== "file" || after.size !== total || after.modifiedAt !== before.modifiedAt)
    return yield* Effect.fail("read-failed" as const);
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
