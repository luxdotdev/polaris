// oxlint-disable-next-line typescript/triple-slash-reference -- noise-handshake and sodium-universal ship no types; this carries them into every consumer.
/// <reference path="./vendor.d.ts" />
/**
 * The hybrid handshake of the relay channel (ADR 0127): Noise IK with the hfs modifier and
 * ML-KEM-768, `Noise_IKhfs_25519+MLKEM768_ChaChaPoly_BLAKE2b`, over noise-handshake's
 * symmetric state. Bodies only; channel.ts adds the record header.
 *
 *   -> e, es, e1, s, ss        init  = e:32  enc(ek):1200  enc(s):48  enc(payload):len+16
 *   <- e, ee, ekem1, se        reply = e:32  enc(ct):1104  enc(empty):16
 */
import type { NoiseKeyPair } from "noise-handshake";
import { generateKeyPair } from "noise-handshake/dh";
import SymmetricState from "noise-handshake/symmetric-state";
import { randombytes_buf } from "sodium-universal";
import {
  ENCAPSULATION_KEY_BYTES,
  KEM_CIPHERTEXT_BYTES,
  KEM_MESSAGE_BYTES,
  KEM_SEED_BYTES,
  mlKem768,
  type Kem,
} from "./kem.ts";

export const PROTOCOL_NAME = "Noise_IKhfs_25519+MLKEM768_ChaChaPoly_BLAKE2b";

const DH_BYTES = 32;

const MAC_BYTES = 16;

const EK_END = DH_BYTES + ENCAPSULATION_KEY_BYTES + MAC_BYTES;

const STATIC_END = EK_END + DH_BYTES + MAC_BYTES;

const CT_END = DH_BYTES + KEM_CIPHERTEXT_BYTES + MAC_BYTES;

/** An init's body with an empty payload: 1,296 bytes. A payload adds its own length. */
export const INIT_BODY_BYTES = STATIC_END + MAC_BYTES;

/** A reply's body: 1,152 bytes, always. */
export const REPLY_BODY_BYTES = CT_END + MAC_BYTES;

/** What a finished handshake leaves: Split's two keys, the hash and the peer's static key. */
export interface HfsResult {
  /** Split's first key: encrypts initiator → responder. */
  readonly toResponder: Uint8Array;
  /** Split's second key: encrypts responder → initiator. */
  readonly toInitiator: Uint8Array;
  readonly handshakeHash: Uint8Array;
  readonly remoteStatic: Uint8Array;
}

/** Fixed values in place of fresh randomness, for known-answer checks only. */
export interface FixedInitiatorRandomness {
  readonly ephemeralSecret: Uint8Array;
  /** ML-KEM's `d ‖ z`, 64 bytes. */
  readonly kemSeed: Uint8Array;
}

export interface FixedResponderRandomness {
  readonly ephemeralSecret: Uint8Array;
  /** ML-KEM's `m`, 32 bytes. */
  readonly kemMessage: Uint8Array;
}

const random = (bytes: number): Uint8Array => {
  const out = new Uint8Array(bytes);
  randombytes_buf(out);

  return out;
};

const concat = (parts: ReadonlyArray<Uint8Array>): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.byteLength, 0));
  parts.reduce((offset, part) => (out.set(part, offset), offset + part.byteLength), 0);

  return out;
};

/** `h` = the name padded with zeros (it is shorter than HASHLEN), `ck = h`, then the prologue and `rs`. */
const start = (prologue: Uint8Array, responderStatic: Uint8Array): SymmetricState => {
  const state = new SymmetricState();
  state.digest.set(new TextEncoder().encode(PROTOCOL_NAME));
  state.chainingKey = Uint8Array.from(state.digest);
  state.mixHash(prologue);
  state.mixHash(responderStatic);

  return state;
};

const finish = (state: SymmetricState, remoteStatic: Uint8Array): HfsResult => {
  const [toResponder, toInitiator] = state.split();
  const handshakeHash = state.getHandshakeHash();
  state._clear();

  return { toResponder, toInitiator, handshakeHash, remoteStatic };
};

/** Zeroes a state's chaining key and cipher key, whether or not Split already cleared them. */
const wipe = (state: SymmetricState): void => {
  state.chainingKey?.fill(0);
  state.key?.fill(0);
  state.chainingKey = null;
  state.key = null;
};

/** The device's half: `init` once, then `finish` with the reply's body. */
export class HfsInitiator {
  private readonly state: SymmetricState;
  private readonly ephemeral: NoiseKeyPair;
  private decapsulationKey: Uint8Array | null = null;

  constructor(
    private readonly local: NoiseKeyPair,
    private readonly remoteStatic: Uint8Array,
    prologue: Uint8Array,
    private readonly fixed?: FixedInitiatorRandomness,
    private readonly kem: Kem = mlKem768
  ) {
    this.state = start(prologue, remoteStatic);
    this.ephemeral = generateKeyPair(fixed?.ephemeralSecret.slice());
  }

  init(payload: Uint8Array = new Uint8Array(0)): Uint8Array {
    const { state } = this;
    state.mixHash(this.ephemeral.publicKey);
    state.mixKey(this.remoteStatic, this.ephemeral);
    const seed = this.fixed?.kemSeed.slice() ?? random(KEM_SEED_BYTES);
    const pair = this.kem.keygen(seed);
    seed.fill(0);
    this.decapsulationKey = pair.decapsulationKey;
    const encapsulationKey = state.encryptAndHash(pair.encapsulationKey);
    const staticKey = state.encryptAndHash(this.local.publicKey);
    state.mixKey(this.remoteStatic, this.local);

    return concat([
      this.ephemeral.publicKey,
      encapsulationKey,
      staticKey,
      state.encryptAndHash(payload),
    ]);
  }

  /**
   * Throws when the reply does not authenticate. Either way the ML-KEM key, the ephemeral
   * key and the chaining key are wiped: a handshake gets one reply.
   */
  finish(reply: Uint8Array): HfsResult {
    const { state, decapsulationKey } = this;

    if (decapsulationKey === null) throw new Error("the handshake is over or was never started");

    try {
      const remoteEphemeral = reply.slice(0, DH_BYTES);
      state.mixHash(remoteEphemeral);
      state.mixKey(remoteEphemeral, this.ephemeral);
      const ciphertext = state.decryptAndHash(reply.subarray(DH_BYTES, CT_END));
      const secret = this.kem.decapsulate(ciphertext, decapsulationKey);
      state.mixKeyNormal(secret);
      secret.fill(0);
      state.mixKey(remoteEphemeral, this.local);
      state.decryptAndHash(reply.subarray(CT_END));

      return finish(state, this.remoteStatic);
    } finally {
      this.dispose();
    }
  }

  /** Wipes what a pending handshake holds; for one that is abandoned. Safe to repeat. */
  dispose(): void {
    this.decapsulationKey?.fill(0);
    this.decapsulationKey = null;
    this.ephemeral.secretKey.fill(0);
    wipe(this.state);
  }
}

/** What the Host learns from an init, before it decides to answer. */
export interface HfsInit {
  readonly remoteStatic: Uint8Array;
  readonly payload: Uint8Array;
}

export interface HfsReply {
  readonly body: Uint8Array;
  readonly result: HfsResult;
}

/** The Host's half: `readInit`, then `reply` once the device is accepted. */
export class HfsResponder {
  private readonly state: SymmetricState;
  private remoteEphemeral: Uint8Array | null = null;
  private remoteStatic: Uint8Array | null = null;
  private encapsulationKey: Uint8Array | null = null;

  constructor(
    private readonly local: NoiseKeyPair,
    prologue: Uint8Array,
    private readonly kem: Kem = mlKem768
  ) {
    this.state = start(prologue, local.publicKey);
  }

  /** Two X25519 operations and no KEM work. Throws when the init does not authenticate. */
  readInit(init: Uint8Array): HfsInit {
    const { state } = this;
    const remoteEphemeral = init.slice(0, DH_BYTES);
    state.mixHash(remoteEphemeral);
    state.mixKey(remoteEphemeral, this.local);
    const encapsulationKey = state.decryptAndHash(init.subarray(DH_BYTES, EK_END));
    const remoteStatic = Uint8Array.from(state.decryptAndHash(init.subarray(EK_END, STATIC_END)));
    state.mixKey(remoteStatic, this.local);
    const payload = state.decryptAndHash(init.subarray(STATIC_END));
    this.remoteEphemeral = remoteEphemeral;
    this.remoteStatic = remoteStatic;
    this.encapsulationKey = encapsulationKey;

    return { remoteStatic, payload };
  }

  /** Throws when the device's ML-KEM key fails FIPS 203's input checks. */
  reply(fixed?: FixedResponderRandomness): HfsReply {
    const { state, remoteEphemeral, remoteStatic, encapsulationKey } = this;

    if (remoteEphemeral === null || remoteStatic === null || encapsulationKey === null)
      throw new Error("reply before readInit");
    const ephemeral = generateKeyPair(fixed?.ephemeralSecret.slice());

    const message = fixed?.kemMessage.slice() ?? random(KEM_MESSAGE_BYTES);
    const { ciphertext, sharedSecret } = this.kem.encapsulate(encapsulationKey, message);
    message.fill(0);

    state.mixHash(ephemeral.publicKey);
    state.mixKey(remoteEphemeral, ephemeral);
    const sealedCiphertext = state.encryptAndHash(ciphertext);
    state.mixKeyNormal(sharedSecret);
    sharedSecret.fill(0);
    state.mixKey(remoteStatic, ephemeral);
    ephemeral.secretKey.fill(0);

    const body = concat([
      ephemeral.publicKey,
      sealedCiphertext,
      state.encryptAndHash(new Uint8Array(0)),
    ]);

    return { body, result: finish(state, remoteStatic) };
  }

  /** Wipes the chaining key of an init that gets no reply. Safe to repeat. */
  dispose(): void {
    wipe(this.state);
    this.encapsulationKey = null;
  }
}
