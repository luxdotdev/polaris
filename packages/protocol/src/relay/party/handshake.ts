/**
 * Both halves of the relay channel's handshake with the randomness as an argument. Internal:
 * the package exports channel.ts's `RelayInitiator` and `acceptHandshake`, which always pass
 * `FRESH`. Only knownAnswer.ts passes fixed values, to replay ADR 0127's vector.
 */
import { randombytes_buf } from "sodium-universal";
import {
  HfsInitiator,
  HfsResponder,
  INIT_BODY_BYTES,
  REPLY_BODY_BYTES,
  type FixedInitiatorRandomness,
  type FixedResponderRandomness,
  type HfsResult,
} from "./hfs.ts";
import {
  attempt,
  HEADER_BYTES,
  readRecord,
  RecordType,
  RelayChannelError,
  RelaySession,
  sameBytes,
  type StaticKeyPair,
  TAG_BYTES,
  writeRecord,
} from "./record.ts";

/** `/3`: the hybrid handshake (ADR 0127). A `/2` party fails the handshake; nothing is negotiated. */
const PROLOGUE = new TextEncoder().encode("polaris-relay-e2e/3");

/** A whole init record with an empty payload: 1,305 bytes. A payload adds its own length. */
export const INIT_RECORD_BYTES = HEADER_BYTES + INIT_BODY_BYTES;

/** A whole reply record: 1,161 bytes, always. */
export const REPLY_RECORD_BYTES = HEADER_BYTES + REPLY_BODY_BYTES;

/** Draw every value from libsodium, as every real handshake does. */
export const FRESH = null;

/** The device's values of a known-answer vector. Never a real connection's. */
export interface KnownAnswerInitiator extends FixedInitiatorRandomness {
  readonly tag: Uint8Array;
}

const sessionOf = (
  result: HfsResult,
  tag: Uint8Array,
  sendKey: Uint8Array,
  receiveKey: Uint8Array
): RelaySession =>
  new RelaySession(tag, result.remoteStatic, result.handshakeHash, sendKey, receiveKey);

const replyBody = (reply: Uint8Array, expected: Uint8Array) => {
  const { type, tag, body } = readRecord(reply);

  if (type !== RecordType.Reply || !sameBytes(tag, expected))
    throw new RelayChannelError({ reason: "malformed", message: "not this handshake's reply" });

  if (body.byteLength !== REPLY_BODY_BYTES)
    throw new RelayChannelError({ reason: "malformed", message: "reply has a bad length" });

  return body;
};

export class InitiatorWithRandomness {
  readonly tag = new Uint8Array(TAG_BYTES);
  readonly init: Uint8Array;
  private readonly handshake: HfsInitiator;

  constructor(
    local: StaticKeyPair | Pick<StaticKeyPair, "publicKey">,
    hostStatic: Uint8Array,
    payload: Uint8Array | undefined,
    randomness: KnownAnswerInitiator | typeof FRESH,
    ss?: Uint8Array
  ) {
    if (randomness === FRESH) randombytes_buf(this.tag);
    else this.tag.set(randomness.tag);
    this.handshake = new HfsInitiator(local, hostStatic, PROLOGUE, randomness ?? undefined);

    try {
      this.init = writeRecord(RecordType.Init, this.tag, this.handshake.init(payload, ss));
    } catch (error) {
      this.handshake.dispose();
      throw error;
    }
  }

  /** One call ends the handshake: a record that is not its reply wipes it as a bad reply does. */
  finish(reply: Uint8Array): RelaySession {
    try {
      const body = replyBody(reply, this.tag);

      const result = attempt("decrypt-failed", "handshake reply failed", () =>
        this.handshake.finish(body)
      );

      return sessionOf(result, this.tag, result.toResponder, result.toInitiator);
    } finally {
      this.handshake.dispose();
    }
  }

  async finishWithDh(reply: Uint8Array, local: StaticDh): Promise<RelaySession> {
    try {
      const body = Uint8Array.from(replyBody(reply, this.tag));

      const result = await this.handshake
        .finishWithDh(body, (peer) => local.derive(peer))
        .catch(() => {
          throw new RelayChannelError({
            reason: "decrypt-failed",
            message: "handshake reply failed",
          });
        });

      return sessionOf(result, this.tag, result.toResponder, result.toInitiator);
    } finally {
      this.handshake.dispose();
    }
  }

  dispose(): void {
    this.handshake.dispose();
  }
}

/** X25519 with a private key held by a platform provider, e.g. WebCrypto. */
export interface StaticDh {
  readonly publicKey: Uint8Array;
  readonly derive: (peer: Uint8Array) => Promise<Uint8Array>;
}

export const beginWithDh = async (
  local: StaticDh,
  host: Uint8Array,
  payload: Uint8Array | undefined,
  randomness: KnownAnswerInitiator | typeof FRESH
) => {
  const hostStatic = Uint8Array.from(host);
  const ss = await local.derive(hostStatic);
  let pending: InitiatorWithRandomness;

  try {
    pending = new InitiatorWithRandomness(local, hostStatic, payload, randomness, ss);
  } finally {
    ss.fill(0);
  }

  let open = true;

  return {
    init: pending.init,
    tag: pending.tag,
    dispose: () => {
      open = false;
      pending.dispose();
    },
    finish: async (record: Uint8Array) => {
      if (!open) throw new Error("the handshake is over");
      open = false;

      return pending.finishWithDh(record, local);
    },
  };
};

export interface AcceptedHandshake {
  readonly session: RelaySession;
  /** The record to send back to the device. */
  readonly reply: Uint8Array;
}

export const acceptWithRandomness = (
  local: StaticKeyPair,
  init: Uint8Array,
  isLinked: (deviceStatic: Uint8Array, payload: Uint8Array) => boolean,
  randomness: FixedResponderRandomness | typeof FRESH
): AcceptedHandshake => {
  const { type, tag, body } = readRecord(init);

  if (type !== RecordType.Init)
    throw new RelayChannelError({ reason: "malformed", message: "not a handshake init" });

  if (body.byteLength < INIT_BODY_BYTES)
    throw new RelayChannelError({ reason: "malformed", message: "init has a bad length" });
  const handshake = new HfsResponder(local, PROLOGUE);

  try {
    const { remoteStatic, payload } = attempt("decrypt-failed", "handshake init failed", () =>
      handshake.readInit(body)
    );

    if (!isLinked(remoteStatic, payload))
      throw new RelayChannelError({ reason: "not-linked", message: "device is not linked" });

    const { body: replyBody, result } = attempt("malformed", "init carries a bad ML-KEM key", () =>
      handshake.reply(randomness ?? undefined)
    );

    return {
      session: sessionOf(result, tag.slice(), result.toInitiator, result.toResponder),
      reply: writeRecord(RecordType.Reply, tag, replyBody),
    };
  } finally {
    // A refused init leaves a chaining key behind; an accepted one already cleared it.
    handshake.dispose();
  }
};
