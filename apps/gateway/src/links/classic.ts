/**
 * The relay channel's previous handshake, `Noise_IK_25519_ChaChaPoly_BLAKE2b` with prologue
 * `polaris-relay-e2e/2`, kept on the gateway's links only while Hosts older than the hybrid
 * handshake exist (README: The link; ADR 0127). Remove with ENG-1242.
 */
import Noise from "noise-handshake";
import {
  readRecord,
  RecordType,
  RelaySession,
  type StaticKeyPair,
  TAG_BYTES,
} from "@polaris/protocol/relay/party";

const PROLOGUE = new TextEncoder().encode("polaris-relay-e2e/2");

/** The device's half of a `/2` handshake, shaped as `RelayInitiator`. */
export class ClassicInitiator {
  readonly tag = crypto.getRandomValues(new Uint8Array(TAG_BYTES));
  readonly init: Uint8Array;
  private readonly noise: Noise;

  constructor(local: StaticKeyPair, hostStatic: Uint8Array) {
    this.noise = new Noise("IK", true, local);
    this.noise.initialise(PROLOGUE, hostStatic);
    this.init = Uint8Array.from([RecordType.Init, ...this.tag, ...this.noise.send()]);
  }

  /** Throws when the reply does not authenticate. */
  finish(reply: Uint8Array): RelaySession {
    const { body } = readRecord(reply);
    // recv zeroes the views it keeps, so it gets its own copy.
    this.noise.recv(body.slice());

    if (!this.noise.complete || this.noise.rs === null) throw new Error("handshake incomplete");

    return new RelaySession(this.tag, this.noise.rs, this.noise.hash, this.noise.tx, this.noise.rx);
  }

  /** Wipes the ephemeral secret and chaining key of a handshake that did not finish. Safe to repeat. */
  dispose(): void {
    const { noise } = this;
    noise.e?.secretKey.fill(0);
    noise.chainingKey?.fill(0);
    noise.key?.fill(0);
    noise.e = null;
    noise.chainingKey = null;
    noise.key = null;
  }
}
