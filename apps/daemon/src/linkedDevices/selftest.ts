/**
 * The Relay route's part of `polaris selftest`: libsodium (sodium-native, embedded by
 * `bun build --compile` through a patched loader) runs a Noise handshake and a sealed
 * record both ways, then the hybrid handshake's known answer (ADR 0127), which also proves
 * ML-KEM-768 in this binary. Returns the lines to print.
 */
import {
  acceptHandshake,
  generateRelayIdentity,
  generateStaticKeyPair,
  handshakeKnownAnswer,
  proveRelayKey,
  RelayInitiator,
} from "@polaris/protocol/relay/party";
import { authMessage, verifyEd25519 } from "@polaris/protocol/relay";

interface SelfTestLine {
  readonly ok: boolean;
  readonly line: string;
}

const mlKemSelfTest = (): SelfTestLine => {
  const failure = handshakeKnownAnswer();

  return failure === null
    ? { ok: true, line: "ml-kem: ok" }
    : { ok: false, line: `ml-kem: the hybrid handshake differs from its vector (${failure})` };
};

export const relaySelfTest = async (): Promise<{
  readonly ok: boolean;
  readonly lines: ReadonlyArray<string>;
}> => {
  const sodium = await sodiumSelfTest();
  const mlKem = mlKemSelfTest();

  return { ok: sodium.ok && mlKem.ok, lines: [sodium.line, mlKem.line] };
};

const sodiumSelfTest = async (): Promise<SelfTestLine> => {
  try {
    const identity = generateRelayIdentity();
    const nonce = crypto.getRandomValues(new Uint8Array(32));
    const signature = proveRelayKey(identity, nonce, "host");

    if (!(await verifyEd25519(identity.publicKey, authMessage(nonce, "host"), signature)))
      return { ok: false, line: "libsodium: the key proof did not verify" };
    const host = generateStaticKeyPair();
    const initiator = new RelayInitiator(generateStaticKeyPair(), host.publicKey);
    const accepted = acceptHandshake(host, initiator.init, () => true);
    const device = initiator.finish(accepted.reply);
    const plaintext = new TextEncoder().encode("polaris selftest");
    const [record] = device.seal(plaintext);
    const opened = record === undefined ? null : accepted.session.open(record);

    return opened !== null && new TextDecoder().decode(opened) === "polaris selftest"
      ? { ok: true, line: "libsodium: ok" }
      : { ok: false, line: "libsodium: a sealed record did not open" };
  } catch (error) {
    return { ok: false, line: `libsodium: unavailable (${String(error)})` };
  }
};
