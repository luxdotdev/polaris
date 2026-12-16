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
import curve from "noise-handshake/dh";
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

const HASH_BYTES = 64;

/** The HKDF output a 32-byte key was cut from: its other half is as secret as the key. */
const outputOf = (key: Uint8Array): Uint8Array =>
  new Uint8Array(
    key.buffer,
    key.byteOffset,
    Math.min(HASH_BYTES, key.buffer.byteLength - key.byteOffset)
  );

const zero = (chainingKey: Uint8Array | null, key: Uint8Array | null): void => {
  chainingKey?.fill(0);

  if (key !== null) outputOf(key).fill(0);
};

/**
 * MixKey(`input`), then zeroes `input` and the chaining key and cipher key the mix replaced:
 * noise-handshake drops the old buffers without clearing them (ADR 0127, Code).
 */
const mix = (state: SymmetricState, input: Uint8Array): void => {
  const { chainingKey, key } = state;

  try {
    state.mixKeyNormal(input);
  } finally {
    input.fill(0);
    zero(chainingKey, key);
  }
};

/** MixKey over the X25519 of `remoteKey` and `local`'s secret; the shared secret is zeroed. */
const mixDh = (state: SymmetricState, remoteKey: Uint8Array, local: NoiseKeyPair): void =>
  mix(state, curve.dh(remoteKey, local));

/** Zeroes a state's chaining key and cipher key, whether or not Split already cleared them. */
const wipe = (state: SymmetricState): void => {
  zero(state.chainingKey, state.key);
  state.chainingKey = null;
  state.key = null;
};

const finish = (state: SymmetricState, remoteStatic: Uint8Array): HfsResult => {
  const [toResponder, toInitiator] = state.split();
  // Split cuts each key from a 64-byte output; the halves it leaves are zeroed.
  outputOf(toResponder).fill(0, toResponder.byteLength);
  outputOf(toInitiator).fill(0, toInitiator.byteLength);
  const handshakeHash = state.getHandshakeHash();
  wipe(state);

  return { toResponder, toInitiator, handshakeHash, remoteStatic };
};

/** The device's half: `init` once, then `finish` with the reply's body. */
export class HfsInitiator {
  private readonly state: SymmetricState;
  private readonly ephemeral: NoiseKeyPair;
  private decapsulationKey: Uint8Array | null = null;

  constructor(
    private readonly local: NoiseKeyPair | Pick<NoiseKeyPair, "publicKey">,
    private readonly remoteStatic: Uint8Array,
    prologue: Uint8Array,
    private readonly fixed?: FixedInitiatorRandomness,
    private readonly kem: Kem = mlKem768
  ) {
    this.state = start(prologue, remoteStatic);
    this.ephemeral = curve.generateKeyPair(fixed?.ephemeralSecret.slice());
  }

  /** Throws on a payload too long for one Noise message; the handshake is then wiped and over. */
  init(payload: Uint8Array = new Uint8Array(0), ss?: Uint8Array): Uint8Array {
    try {
      return this.write(payload, ss);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  // A non-extractable static key supplies only its DH result. The ephemeral pair stays local.
  private mixStatic(peer: Uint8Array, shared: Uint8Array | undefined): void {
    if (shared !== undefined) mix(this.state, shared);
    else if ("secretKey" in this.local) mixDh(this.state, peer, this.local);
    else throw new Error("missing static DH result");
  }

  private write(payload: Uint8Array, ss?: Uint8Array): Uint8Array {
    const { state } = this;
    state.mixHash(this.ephemeral.publicKey);
    mixDh(state, this.remoteStatic, this.ephemeral);
    const encapsulationKey = state.encryptAndHash(this.generate());
    const staticKey = state.encryptAndHash(this.local.publicKey);
    this.mixStatic(this.remoteStatic, ss);

    return concat([
      this.ephemeral.publicKey,
      encapsulationKey,
      staticKey,
      state.encryptAndHash(payload),
    ]);
  }

  /** A one-time ML-KEM key pair: keeps the decapsulation key, returns the encapsulation key. */
  private generate(): Uint8Array {
    const seed = this.fixed?.kemSeed.slice() ?? random(KEM_SEED_BYTES);

    try {
      const pair = this.kem.keygen(seed);
      this.decapsulationKey = pair.decapsulationKey;

      return pair.encapsulationKey;
    } finally {
      seed.fill(0);
    }
  }

  /** Read e, ee and ekem1 before either static key implementation can see the peer's e. */
  private readKem(reply: Uint8Array): Uint8Array {
    const { state, decapsulationKey } = this;

    if (decapsulationKey === null) throw new Error("the handshake is over or was never started");
    const remoteEphemeral = reply.slice(0, DH_BYTES);
    state.mixHash(remoteEphemeral);
    mixDh(state, remoteEphemeral, this.ephemeral);
    const ciphertext = state.decryptAndHash(reply.subarray(DH_BYTES, CT_END));
    mix(state, this.kem.decapsulate(ciphertext, decapsulationKey));

    return remoteEphemeral;
  }

  private complete(reply: Uint8Array, remoteEphemeral: Uint8Array, se?: Uint8Array): HfsResult {
    this.mixStatic(remoteEphemeral, se);
    this.state.decryptAndHash(reply.subarray(CT_END));

    return finish(this.state, this.remoteStatic);
  }

  /** Success or failure wipes the keys: a handshake gets one reply. */
  finish(reply: Uint8Array): HfsResult {
    try {
      return this.complete(reply, this.readKem(reply));
    } finally {
      this.dispose();
    }
  }

  async finishWithDh(
    reply: Uint8Array,
    derive: (peer: Uint8Array) => Promise<Uint8Array>
  ): Promise<HfsResult> {
    let se: Uint8Array | undefined;

    try {
      const remoteEphemeral = this.readKem(reply);
      se = await derive(remoteEphemeral);

      // The connection may have closed while the platform was deriving se.
      if (this.decapsulationKey === null) throw new Error("the handshake is over");

      return this.complete(reply, remoteEphemeral, se);
    } finally {
      se?.fill(0);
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
    mixDh(state, remoteEphemeral, this.local);
    const encapsulationKey = state.decryptAndHash(init.subarray(DH_BYTES, EK_END));
    const remoteStatic = Uint8Array.from(state.decryptAndHash(init.subarray(EK_END, STATIC_END)));
    mixDh(state, remoteStatic, this.local);
    const payload = state.decryptAndHash(init.subarray(STATIC_END));
    this.remoteEphemeral = remoteEphemeral;
    this.remoteStatic = remoteStatic;
    this.encapsulationKey = encapsulationKey;

    return { remoteStatic, payload };
  }

  /**
   * Throws when the device's ML-KEM key fails FIPS 203's input checks. Either way the
   * ephemeral key, ML-KEM's `m` and the chaining key are wiped: an init gets one reply.
   */
  reply(fixed?: FixedResponderRandomness): HfsReply {
    const { state, remoteEphemeral, remoteStatic, encapsulationKey } = this;

    if (remoteEphemeral === null || remoteStatic === null || encapsulationKey === null)
      throw new Error("reply before readInit");
    const ephemeral = curve.generateKeyPair(fixed?.ephemeralSecret.slice());
    const message = fixed?.kemMessage.slice() ?? random(KEM_MESSAGE_BYTES);

    try {
      const { ciphertext, sharedSecret } = this.kem.encapsulate(encapsulationKey, message);
      state.mixHash(ephemeral.publicKey);
      mixDh(state, remoteEphemeral, ephemeral);
      const sealedCiphertext = state.encryptAndHash(ciphertext);
      mix(state, sharedSecret);
      mixDh(state, remoteStatic, ephemeral);

      const body = concat([
        ephemeral.publicKey,
        sealedCiphertext,
        state.encryptAndHash(new Uint8Array(0)),
      ]);

      return { body, result: finish(state, remoteStatic) };
    } finally {
      message.fill(0);
      ephemeral.secretKey.fill(0);
      this.dispose();
    }
  }

  /** Wipes the chaining key of an init that gets no reply. Safe to repeat. */
  dispose(): void {
    wipe(this.state);
    this.encapsulationKey = null;
  }
}
