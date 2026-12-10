/**
 * Wire framing for byte-stream transports (SSH stdio, local Unix sockets).
 *
 *   frame      = length:u32be kind:u8 body          (length counts kind + body)
 *   kind 0     = JSON message, UTF-8
 *   kind 1     = blob chunk: idLength:u8 id:utf8 flags:u8 bytes
 *                flags bit 0 = final chunk of this blob
 *                flags bit 1 = aborted: the sender failed; drop what arrived
 *
 * Large payloads (file reads, diffs, attachments) travel as blob chunks
 * referenced by BlobId from the JSON messages, so they never block a stream.
 */

export const FrameKind = { Json: 0, Blob: 1 } as const;

export const MAX_FRAME_BYTES = 16 * 1024 * 1024;

export const BLOB_CHUNK_BYTES = 256 * 1024;

export type Frame =
  | { readonly kind: "json"; readonly text: string }
  | {
      readonly kind: "blob";
      readonly blobId: string;
      readonly final: boolean;
      /** The sender gave up on this blob (its source failed); discard it. */
      readonly aborted: boolean;
      readonly bytes: Uint8Array;
    };

export class FrameError extends Error {
  override readonly name = "FrameError";
}

const encoder = new TextEncoder();

const decoder = new TextDecoder();

const header = (bodyLength: number, kind: number): Uint8Array => {
  const length = bodyLength + 1;

  if (length > MAX_FRAME_BYTES) throw new FrameError(`frame of ${length} bytes exceeds limit`);
  const out = new Uint8Array(5);
  new DataView(out.buffer).setUint32(0, length);
  out[4] = kind;

  return out;
};

const concat = (parts: ReadonlyArray<Uint8Array>): Uint8Array => {
  let size = 0;

  for (const p of parts) size += p.byteLength;
  const out = new Uint8Array(size);
  let offset = 0;

  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }

  return out;
};

export const encodeJsonFrame = (text: string): Uint8Array => {
  const body = encoder.encode(text);

  return concat([header(body.byteLength, FrameKind.Json), body]);
};

export const encodeBlobFrame = (
  blobId: string,
  bytes: Uint8Array,
  final: boolean,
  aborted = false
): Uint8Array => {
  const id = encoder.encode(blobId);

  if (id.byteLength > 255) throw new FrameError("blob id longer than 255 bytes");
  const meta = new Uint8Array(id.byteLength + 2);
  meta[0] = id.byteLength;
  meta.set(id, 1);
  meta[id.byteLength + 1] = (final ? 1 : 0) | (aborted ? 2 : 0);

  return concat([header(meta.byteLength + bytes.byteLength, FrameKind.Blob), meta, bytes]);
};

/** Splits `bytes` into blob frames of at most BLOB_CHUNK_BYTES. Always emits a final frame. */
export function* encodeBlob(blobId: string, bytes: Uint8Array): Generator<Uint8Array, void> {
  if (bytes.byteLength === 0) {
    yield encodeBlobFrame(blobId, bytes, true);

    return;
  }

  for (let offset = 0; offset < bytes.byteLength; offset += BLOB_CHUNK_BYTES) {
    const end = Math.min(offset + BLOB_CHUNK_BYTES, bytes.byteLength);
    yield encodeBlobFrame(blobId, bytes.subarray(offset, end), end === bytes.byteLength);
  }
}

/** A split frame's first buffer holds up to this (any blob chunk); a larger frame gets its full size once it outgrows it. */
export const EAGER_FRAME_BYTES = BLOB_CHUNK_BYTES + 1024;

/**
 * Incremental decoder: feed arbitrary byte chunks, get whole frames back.
 *
 * A frame split across chunks is copied into one buffer as its pieces arrive.
 * The buffer starts at most EAGER_FRAME_BYTES, so a header alone reserves no more than
 * that; a larger frame moves once, after that many bytes arrived, into a buffer of its
 * own size, so no byte is copied more than twice. A blob frame inside one chunk has its
 * bytes copied out into a buffer of their own size. Nothing aliases the caller's chunk
 * (a Node Buffer included) once `push` returns, so the caller may reuse it.
 */
export class FrameDecoder {
  /** Header bytes of a frame whose length is not known yet. */
  private readonly head = new Uint8Array(4);
  private headFill = 0;
  /** Size of the frame being assembled from several chunks (header included); 0 when none. */
  private total = 0;
  private fill = 0;
  /** Its bytes so far, in a buffer of at most `total`. */
  private frame = new Uint8Array(0);

  push(chunk: Uint8Array): Array<Frame> {
    const frames: Array<Frame> = [];
    let at = 0;

    while (at < chunk.byteLength) {
      if (this.total === 0 && this.headFill === 0 && chunk.byteLength - at >= 4) {
        const length = frameLength(chunk, at);

        if (chunk.byteLength - at - 4 >= length) {
          frames.push(decodeBody(chunk[at + 4], chunk.subarray(at + 5, at + 4 + length), true));
          at += 4 + length;
          continue;
        }

        this.start(4 + length);
      }

      at = this.total === 0 ? this.takeHead(chunk, at) : this.fillFrame(chunk, at, frames);
    }

    return frames;
  }

  get pendingBytes(): number {
    return this.headFill + this.fill;
  }

  /** Bytes allocated for the frame being assembled; 0 when none is. */
  get reservedBytes(): number {
    return this.frame.byteLength;
  }

  private start(total: number): void {
    this.total = total;
    this.frame = new Uint8Array(Math.min(total, EAGER_FRAME_BYTES));
  }

  /** Gathers a header split across chunks; once whole, starts the frame it sizes. */
  private takeHead(chunk: Uint8Array, at: number): number {
    const n = Math.min(4 - this.headFill, chunk.byteLength - at);
    this.head.set(chunk.subarray(at, at + n), this.headFill);
    this.headFill += n;

    if (this.headFill === 4) {
      this.headFill = 0;
      this.start(4 + frameLength(this.head, 0));
      this.append(this.head);
    }

    return at + n;
  }

  private append(piece: Uint8Array): void {
    const need = this.fill + piece.byteLength;

    if (need > this.frame.byteLength) {
      const grown = new Uint8Array(this.total);
      grown.set(this.frame.subarray(0, this.fill));
      this.frame = grown;
    }

    this.frame.set(piece, this.fill);
    this.fill = need;
  }

  /** Copies what `chunk` has of the frame being assembled; emits it once whole. */
  private fillFrame(chunk: Uint8Array, at: number, frames: Array<Frame>): number {
    const n = Math.min(this.total - this.fill, chunk.byteLength - at);
    this.append(chunk.subarray(at, at + n));

    if (this.fill === this.total) {
      const frame = this.frame;
      this.total = 0;
      this.fill = 0;
      this.frame = new Uint8Array(0);
      frames.push(decodeBody(frame[4], frame.subarray(5), false));
    }

    return at + n;
  }
}

/** The length field at `at`; throws on one outside 1..MAX_FRAME_BYTES. */
const frameLength = (bytes: Uint8Array, at: number): number => {
  const length = new DataView(bytes.buffer, bytes.byteOffset + at, 4).getUint32(0);

  if (length < 1 || length > MAX_FRAME_BYTES) throw new FrameError(`bad frame length ${length}`);

  return length;
};

// `viewed`: `body` views the caller's chunk, so blob bytes are copied out of it with
// `new Uint8Array(view)`; a Node Buffer's own `slice` would return another view.
const decodeBody = (kind: number | undefined, body: Uint8Array, viewed: boolean): Frame => {
  switch (kind) {
    case FrameKind.Json:
      return { kind: "json", text: decoder.decode(body) };
    case FrameKind.Blob: {
      const idLength = body[0] ?? 0;

      if (body.byteLength < idLength + 2) throw new FrameError("truncated blob frame");

      return {
        kind: "blob",
        blobId: decoder.decode(body.subarray(1, 1 + idLength)),
        final: ((body[1 + idLength] ?? 0) & 1) === 1,
        aborted: ((body[1 + idLength] ?? 0) & 2) === 2,
        bytes: viewed ? new Uint8Array(body.subarray(2 + idLength)) : body.subarray(2 + idLength),
      };
    }

    default:
      throw new FrameError(`unknown frame kind ${kind}`);
  }
};
