import { Effect, Schema, SchemaGetter, SchemaParser } from "effect";
import { Base64 } from "effect/encoding";
import { Rpc, RpcGroup } from "effect/rpc";
import { BlobId } from "./ids.ts";

export class FileError extends Schema.TaggedError<FileError>()("FileError", {
  path: Schema.String,
  code: Schema.String,
  message: Schema.String,
}) {}

// Native encoding avoids building a string one character at a time for every fragment. Hermes may lack either method.
const encodeArchive = (bytes: Uint8Array & { toBase64?: () => string }) =>
  bytes.toBase64?.() ?? Base64.encode(bytes);

const decodePortable = SchemaParser.decodeUnknownEffect(Schema.Uint8ArrayFromBase64);

const decodeArchive = (text: string) => {
  const runtime: typeof Uint8Array & { fromBase64?: (text: string) => Uint8Array } = Uint8Array;

  // Native decoders also accept whitespace and missing padding. Leave noncanonical inputs to Effect.
  if (runtime.fromBase64 && text.length % 4 === 0 && !/\s/u.test(text)) {
    try {
      return Effect.succeed(runtime.fromBase64(text));
    } catch {
      // Let the portable codec supply the usual schema issue.
    }
  }

  return decodePortable(text);
};

const ArchiveBytes = Schema.String.annotate({ format: "byte", contentEncoding: "base64" }).pipe(
  Schema.decodeTo(Schema.Uint8Array, {
    decode: SchemaGetter.transformEffect(decodeArchive),
    encode: SchemaGetter.transform(encodeArchive),
  })
);

const ArchiveCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** One ordered ZIP fragment. Counts are cumulative through this fragment; bytesDone counts ZIP bytes. */
export const ArchiveChunk = Schema.Struct({
  bytes: ArchiveBytes,
  entriesDone: ArchiveCount,
  entriesTotal: ArchiveCount,
  bytesDone: ArchiveCount,
});

export type ArchiveChunk = typeof ArchiveChunk.Type;

/**
 * Stream a folder as a ZIP. Send bounded fragments (one per RPC chunk) so stream acknowledgements
 * backpressure the producer and cancellation stops it. Unlike a single ReadFile BlobId, this keeps
 * progress with its bytes and lets the Client write each fragment without assembling the archive.
 */
export const FilesArchive = Rpc.make("files.archive", {
  payload: { path: Schema.String },
  success: ArchiveChunk,
  error: FileError,
  stream: true,
});

export const SearchPaths = Rpc.make("files.searchPaths", {
  payload: { root: Schema.String, query: Schema.String, limit: Schema.Int },
  success: Schema.Array(Schema.Struct({ path: Schema.String, score: Schema.Number })),
  error: FileError,
});

export const Grep = Rpc.make("files.grep", {
  payload: {
    root: Schema.String,
    pattern: Schema.String,
    regex: Schema.Boolean,
    caseSensitive: Schema.Boolean,
    limit: Schema.Int,
  },
  success: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      line: Schema.Int,
      column: Schema.Int,
      text: Schema.String,
    })
  ),
  error: FileError,
});

export const FileKind = Schema.Literals(["file", "directory", "symlink", "other"]);

export class FileEntry extends Schema.Class<FileEntry>("FileEntry")({
  name: Schema.String,
  path: Schema.String,
  kind: FileKind,
  size: Schema.Int,
  modifiedAt: Schema.String,
}) {}

/** What `files.read` returns: inline text, or a BlobId whose bytes follow as binary side-chunks. */
export const FileContent = Schema.TaggedUnion({
  Inline: { text: Schema.String },
  Blob: { blobId: BlobId },
});

export type FileContent = typeof FileContent.Type;

/** Version of the exact bytes returned by readVersioned; hash is lowercase SHA-256. */
export class FileVersion extends Schema.Class<FileVersion>("FileVersion")({
  mtimeMs: Schema.Number,
  size: Schema.Int,
  hash: Schema.String,
}) {}

export class ChangedOnDisk extends Schema.TaggedError<ChangedOnDisk>()("ChangedOnDisk", {
  path: Schema.String,
  /** Null means the file was deleted. */
  current: Schema.NullOr(FileVersion),
}) {}

/**
 * The largest file `files.readVersioned` reads; a larger one fails with a `FileError`
 * whose code (and message prefix) is `EFBIG`, before the Daemon allocates anything.
 */
export const EDITOR_FILE_MAX_BYTES = 64 * 1024 * 1024;

export const ReadVersionedFile = Rpc.make("files.readVersioned", {
  payload: { path: Schema.String },
  success: Schema.Struct({
    version: FileVersion,
    mimeType: Schema.String,
    content: FileContent,
  }),
  error: FileError,
});

export const WriteFile = Rpc.make("files.write", {
  payload: { path: Schema.String, expected: FileVersion, content: FileContent },
  success: FileVersion,
  error: Schema.Union([FileError, ChangedOnDisk]),
});

export const CreateFile = Rpc.make("files.create", {
  payload: { path: Schema.String, kind: Schema.Literals(["file", "directory"]) },
  success: FileEntry,
  error: FileError,
});

export const RenameFile = Rpc.make("files.rename", {
  payload: { path: Schema.String, destination: Schema.String },
  success: FileEntry,
  error: FileError,
});

/** permanent must be true only after the Client confirms deletion; false never falls back to unlink. */
export const DeleteFile = Rpc.make("files.delete", {
  payload: { path: Schema.String, permanent: Schema.Boolean },
  success: Schema.Struct({ method: Schema.Literals(["trash", "permanent"]) }),
  error: FileError,
});

/** Snapshot first, then invalidations (null on deletion); close the stream when the tab closes. */
export const WatchFile = Rpc.make("files.watchFile", {
  payload: { path: Schema.String },
  success: Schema.Struct({ path: Schema.String, version: Schema.NullOr(FileVersion) }),
  error: FileError,
  stream: true,
});

export class EditorFileRpcs extends RpcGroup.make(
  ReadVersionedFile,
  WriteFile,
  CreateFile,
  RenameFile,
  DeleteFile,
  WatchFile
) {}
