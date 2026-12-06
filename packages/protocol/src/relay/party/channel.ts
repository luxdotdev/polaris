// oxlint-disable-next-line typescript/triple-slash-reference -- noise-handshake and sodium-universal ship no types; this carries them into every consumer.
/// <reference path="./vendor.d.ts" />
/**
 * The end-to-end channel between a Linked Device and a Daemon: Noise
 * `IKhfs_25519+MLKEM768_ChaChaPoly_BLAKE2b` (hfs.ts, ADR 0127). The device initiates with
 * the host's static key from the link QR code; the host accepts only devices
 * it linked. Records are carrier-agnostic, so a later direct path carries them unchanged.
 *
 *   record = type:u8 tag:8 body
 *   type 1 = handshake init (Noise message 1)   type 2 = handshake reply (message 2)
 *   type 3 = data: one Noise transport message, authenticated with `type tag` as AD
 */
import CipherState from "noise-handshake/cipher";
import { generateKeyPair } from "noise-handshake/dh";
import { randombytes_buf } from "sodium-universal";
import { Schema } from "effect";
import { MAX_RECORD_BYTES } from "../wire.ts";
import {
  HfsInitiator,
  HfsResponder,
  INIT_BODY_BYTES,
  REPLY_BODY_BYTES,
  type FixedInitiatorRandomness,
  type FixedResponderRandomness,
  type HfsResult,
} from "./hfs.ts";

export const RecordType = { Init: 1, Reply: 2, Data: 3 } as const;

export const TAG_BYTES = 8;

const HEADER_BYTES = 1 + TAG_BYTES;

/** The largest plaintext in one data record: Noise's 65535-byte message less the 16-byte MAC. */
export const MAX_PLAINTEXT_CHUNK = 65_535 - 16;

/** Sessions stop before Noise's 32-bit nonce wraps; the device then handshakes again. */
const MAX_MESSAGES = 2 ** 32 - 1;

/** `/3`: the hybrid handshake (ADR 0127). A `/2` party fails the handshake; nothing is negotiated. */
const PROLOGUE = new TextEncoder().encode("polaris-relay-e2e/3");

/** A whole init record with an empty payload: 1,305 bytes. A payload adds its own length. */
export const INIT_RECORD_BYTES = HEADER_BYTES + INIT_BODY_BYTES;

/** A whole reply record: 1,161 bytes, always. */
export const REPLY_RECORD_BYTES = HEADER_BYTES + REPLY_BODY_BYTES;

/** Fixed values in place of the device's fresh randomness, for known-answer checks only. */
export interface FixedInitiator extends FixedInitiatorRandomness {
  readonly tag: Uint8Array;
}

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

const writeRecord = (type: number, tag: Uint8Array, body: Uint8Array): Uint8Array => {
  const out = new Uint8Array(HEADER_BYTES + body.byteLength);
  out[0] = type;
  out.set(tag, 1);
  out.set(body, HEADER_BYTES);

  return out;
};

const attempt = <A>(reason: RelayChannelError["reason"], message: string, run: () => A): A => {
  try {
    return run();
  } catch {
    throw new RelayChannelError({ reason, message });
  }
};

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.byteLength === b.byteLength && a.every((byte, i) => byte === b[i]);

/** One established Noise session: seals plaintext into data records and opens the peer's. */
export class RelaySession {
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
    sendKey: Uint8Array,
    receiveKey: Uint8Array
  ) {
    this.sender = new CipherState(sendKey);
    this.receiver = new CipherState(receiveKey);
    this.ad = writeRecord(RecordType.Data, tag, new Uint8Array(0));
  }

  /** Data records for `bytes`, split into chunks of at most MAX_PLAINTEXT_CHUNK, in order. */
  seal(bytes: Uint8Array): Array<Uint8Array> {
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

/** The device's half of a handshake: `init` goes to the host, its reply comes back to `finish`. */
export class RelayInitiator {
  readonly tag = new Uint8Array(TAG_BYTES);
  readonly init: Uint8Array;
  private readonly handshake: HfsInitiator;

  /** `payload` travels encrypted to the host inside the init (a link request, ADR 0083). */
  constructor(
    local: StaticKeyPair,
    hostStatic: Uint8Array,
    payload?: Uint8Array,
    fixed?: FixedInitiator
  ) {
    if (fixed === undefined) randombytes_buf(this.tag);
    else this.tag.set(fixed.tag);
    this.handshake = new HfsInitiator(local, hostStatic, PROLOGUE, fixed);
    this.init = writeRecord(RecordType.Init, this.tag, this.handshake.init(payload));
  }

  finish(reply: Uint8Array): RelaySession {
    const { type, tag, body } = readRecord(reply);

    if (type !== RecordType.Reply || !sameBytes(tag, this.tag))
      throw new RelayChannelError({ reason: "malformed", message: "not this handshake's reply" });

    if (body.byteLength !== REPLY_BODY_BYTES)
      throw new RelayChannelError({ reason: "malformed", message: "reply has a bad length" });

    const result = attempt("decrypt-failed", "handshake reply failed", () =>
      this.handshake.finish(body)
    );

    return sessionOf(result, this.tag, result.toResponder, result.toInitiator);
  }
}

const sessionOf = (
  result: HfsResult,
  tag: Uint8Array,
  sendKey: Uint8Array,
  receiveKey: Uint8Array
): RelaySession =>
  new RelaySession(tag, result.remoteStatic, result.handshakeHash, sendKey, receiveKey);

/**
 * The host's half: answers a device's init when `isLinked` accepts the device's
 * proven static key, before anything is sent back.
 */
export interface AcceptedHandshake {
  readonly session: RelaySession;
  /** The record to send back to the device. */
  readonly reply: Uint8Array;
}

/**
 * `isLinked` also gets the init's decrypted payload (empty unless the device sent one),
 * so a host can accept a device it is linking from what the payload proves. It runs before
 * any ML-KEM work. `fixed` is for known-answer checks only.
 */
export const acceptHandshake = (
  local: StaticKeyPair,
  init: Uint8Array,
  isLinked: (deviceStatic: Uint8Array, payload: Uint8Array) => boolean,
  fixed?: FixedResponderRandomness
): AcceptedHandshake => {
  const { type, tag, body } = readRecord(init);

  if (type !== RecordType.Init)
    throw new RelayChannelError({ reason: "malformed", message: "not a handshake init" });

  if (body.byteLength < INIT_BODY_BYTES)
    throw new RelayChannelError({ reason: "malformed", message: "init has a bad length" });
  const handshake = new HfsResponder(local, PROLOGUE);

  const { remoteStatic, payload } = attempt("decrypt-failed", "handshake init failed", () =>
    handshake.readInit(body)
  );

  if (!isLinked(remoteStatic, payload))
    throw new RelayChannelError({ reason: "not-linked", message: "device is not linked" });

  const { body: replyBody, result } = attempt("malformed", "init carries a bad ML-KEM key", () =>
    handshake.reply(fixed)
  );

  const reply = writeRecord(RecordType.Reply, tag, replyBody);

  return {
    session: sessionOf(result, tag.slice(), result.toInitiator, result.toResponder),
    reply,
  };
};
