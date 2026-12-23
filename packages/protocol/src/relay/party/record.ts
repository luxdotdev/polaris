// oxlint-disable-next-line typescript/triple-slash-reference -- noise-handshake and sodium-universal ship no types; this carries them into every consumer.
/// <reference path="./vendor.d.ts" />
/**
 * The relay channel's records and established sessions (channel.ts has the layout). Its
 * helpers are shared with handshake.ts; channel.ts re-exports the public names.
 */
import CipherState from "noise-handshake/cipher";
import { generateKeyPair } from "noise-handshake/dh";
import { Schema } from "effect";
import { MAX_RECORD_BYTES } from "../wire.ts";

export const RecordType = { Init: 1, Reply: 2, Data: 3 } as const;

export const TAG_BYTES = 8;

export const HEADER_BYTES = 1 + TAG_BYTES;

/** The largest plaintext in one data record: Noise's 65535-byte message less the 16-byte MAC. */
export const MAX_PLAINTEXT_CHUNK = 65_535 - 16;

/** Sessions stop before Noise's 32-bit nonce wraps; the device then handshakes again. */
const MAX_MESSAGES = 2 ** 32 - 1;

export interface StaticKeyPair {
  readonly publicKey: Uint8Array;
  readonly secretKey: Uint8Array;
}

export class RelayChannelError extends Schema.TaggedError<RelayChannelError>()(
  "RelayChannelError",
  {
    reason: Schema.Literals(["malformed", "not-linked", "decrypt-failed", "exhausted"]),
    message: Schema.String,
  }
) {}

/** A fresh X25519 static key pair for Noise. The private half never leaves its party. */
export const generateStaticKeyPair = (): StaticKeyPair => generateKeyPair();

/** The static key pair of a stored 32-byte X25519 secret key. */
export const staticKeyPairFromSecret = (secretKey: Uint8Array): StaticKeyPair =>
  generateKeyPair(secretKey);

export interface RecordHeader {
  readonly type: number;
  readonly tag: Uint8Array;
  readonly body: Uint8Array;
}

/** The record's type, session tag and body (views), or an error when it is too short or too long. */
export const readRecord = (record: Uint8Array): RecordHeader => {
  if (record.byteLength <= HEADER_BYTES || record.byteLength > MAX_RECORD_BYTES)
    throw new RelayChannelError({ reason: "malformed", message: "record has a bad length" });

  return {
    type: record[0] ?? 0,
    tag: record.subarray(1, HEADER_BYTES),
    body: record.subarray(HEADER_BYTES),
  };
};

export const writeRecord = (type: number, tag: Uint8Array, body: Uint8Array): Uint8Array => {
  const out = new Uint8Array(HEADER_BYTES + body.byteLength);
  out[0] = type;
  out.set(tag, 1);
  out.set(body, HEADER_BYTES);

  return out;
};

export const attempt = <A>(
  reason: RelayChannelError["reason"],
  message: string,
  run: () => A
): A => {
  try {
    return run();
  } catch {
    throw new RelayChannelError({ reason, message });
  }
};

export const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.byteLength === b.byteLength && a.every((byte, i) => byte === b[i]);

/**
 * One established Noise session: seals plaintext into data records and opens the peer's.
 * It owns its two transport keys; whoever ends the session calls `dispose`.
 */
export class RelaySession {
  private disposed = false;
  private sent = 0;
  private received = 0;
  private readonly sender: CipherState;
  private readonly receiver: CipherState;
  private readonly ad: Uint8Array;

  constructor(
    readonly tag: Uint8Array,
    /** The peer's Noise static key, proven by the handshake. */
    readonly remoteStatic: Uint8Array,
    /** Noise's handshake hash: equal on both sides, usable as a channel binding. */
    readonly handshakeHash: Uint8Array,
    private readonly sendKey: Uint8Array,
    private readonly receiveKey: Uint8Array
  ) {
    this.sender = new CipherState(sendKey);
    this.receiver = new CipherState(receiveKey);
    this.ad = writeRecord(RecordType.Data, tag, new Uint8Array(0));
  }

  /** Zeroes both transport keys (ADR 0127); `seal` and `open` fail from then on. Safe to repeat. */
  dispose(): void {
    this.disposed = true;
    this.sendKey.fill(0);
    this.receiveKey.fill(0);
  }

  // A zeroed key still encrypts, so nothing may reach the ciphers after `dispose`.
  private assertOpen(): void {
    if (this.disposed)
      throw new RelayChannelError({ reason: "exhausted", message: "the session ended" });
  }

  /** Data records for `bytes`, split into chunks of at most MAX_PLAINTEXT_CHUNK, in order. */
  seal(bytes: Uint8Array): Array<Uint8Array> {
    this.assertOpen();
    const records: Array<Uint8Array> = [];
    let offset = 0;

    do {
      if (this.sent >= MAX_MESSAGES)
        throw new RelayChannelError({
          reason: "exhausted",
          message: "session needs a new handshake",
        });
      const chunk = bytes.subarray(offset, offset + MAX_PLAINTEXT_CHUNK);
      records.push(writeRecord(RecordType.Data, this.tag, this.sender.encrypt(chunk, this.ad)));
      this.sent++;
      offset += MAX_PLAINTEXT_CHUNK;
    } while (offset < bytes.byteLength);

    return records;
  }

  /** The plaintext of the next data record. Records must arrive in order; a gap fails here. */
  open(record: Uint8Array): Uint8Array {
    this.assertOpen();
    const { type, tag, body } = readRecord(record);

    if (type !== RecordType.Data || !sameBytes(tag, this.tag))
      throw new RelayChannelError({
        reason: "malformed",
        message: "not a data record of this session",
      });

    if (this.received >= MAX_MESSAGES)
      throw new RelayChannelError({
        reason: "exhausted",
        message: "session needs a new handshake",
      });

    const plaintext = attempt("decrypt-failed", "record failed authentication", () =>
      this.receiver.decrypt(body, this.ad)
    );

    this.received++;

    return plaintext;
  }
}
