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
import {
  acceptWithRandomness,
  beginWithDh,
  type StaticDh,
  FRESH,
  InitiatorWithRandomness,
  type AcceptedHandshake,
} from "./handshake.ts";
import type { RelaySession, StaticKeyPair } from "./record.ts";

export {
  INIT_RECORD_BYTES,
  REPLY_RECORD_BYTES,
  type AcceptedHandshake,
  type StaticDh,
} from "./handshake.ts";

export {
  generateStaticKeyPair,
  MAX_PLAINTEXT_CHUNK,
  readRecord,
  RecordType,
  RelayChannelError,
  RelaySession,
  staticKeyPairFromSecret,
  TAG_BYTES,
  type RecordHeader,
  type StaticKeyPair,
} from "./record.ts";

/**
 * The device's half of a handshake: `init` goes to the host, its reply comes back to `finish`.
 * Every handshake draws fresh randomness; nothing here can fix it.
 */
export class RelayInitiator {
  /** Same channel, but `ss` and `se` are computed asynchronously by a platform key. */
  static withDh(local: StaticDh, hostStatic: Uint8Array, payload?: Uint8Array) {
    return beginWithDh(local, hostStatic, payload, FRESH);
  }

  readonly tag: Uint8Array;
  readonly init: Uint8Array;
  private readonly handshake: InitiatorWithRandomness;

  /** `payload` travels encrypted to the host inside the init (a link request, ADR 0083). */
  constructor(local: StaticKeyPair, hostStatic: Uint8Array, payload?: Uint8Array) {
    this.handshake = new InitiatorWithRandomness(local, hostStatic, payload, FRESH);
    this.tag = this.handshake.tag;
    this.init = this.handshake.init;
  }

  /** The session, or an error. Any call ends the handshake and wipes its secrets, a malformed record too. */
  finish(reply: Uint8Array): RelaySession {
    return this.handshake.finish(reply);
  }

  /** Wipes the secrets of a handshake that will get no reply. `finish` then fails. */
  dispose(): void {
    this.handshake.dispose();
  }
}

/**
 * The host's half: `isLinked` gets the device's proven static key and the init's decrypted
 * payload (empty unless the device sent one), so a host can accept a device it is linking
 * from what the payload proves. It runs before any ML-KEM work and before anything is sent.
 */
export const acceptHandshake = (
  local: StaticKeyPair,
  init: Uint8Array,
  isLinked: (deviceStatic: Uint8Array, payload: Uint8Array) => boolean
): AcceptedHandshake => acceptWithRandomness(local, init, isLinked, FRESH);
