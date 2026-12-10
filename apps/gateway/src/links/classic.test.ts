import { expect, spyOn, test } from "bun:test";
import { generateStaticKeyPair, RecordType } from "@polaris/protocol/relay/party";
import curve from "noise-handshake/dh";
import { ClassicInitiator } from "./classic.ts";

/** The chaining and cipher keys a pending `/2` init holds, read before `dispose` drops them. */
const pendingSecrets = (initiator: ClassicInitiator) =>
  [initiator["noise"].chainingKey, initiator["noise"].key].filter((key) => key !== null);

test("a /2 init whose reply fails is wiped by dispose: its ephemeral secret and chaining key (ENG-1460)", () => {
  const keyPairs = spyOn(curve, "generateKeyPair");

  try {
    const initiator = new ClassicInitiator(
      generateStaticKeyPair(),
      generateStaticKeyPair().publicKey
    );

    // SAFETY: the init generated its ephemeral key pair, the last call recorded.
    const ephemeral = keyPairs.mock.results.at(-1)?.value as ReturnType<
      typeof curve.generateKeyPair
    >;

    const held = [ephemeral.secretKey, ...pendingSecrets(initiator)];
    const forged = Uint8Array.from([RecordType.Reply, ...initiator.tag, ...new Uint8Array(48)]);

    expect(held).toHaveLength(3);
    expect(held.every((secret) => secret.some((byte) => byte !== 0))).toBe(true);
    expect(() => initiator.finish(forged)).toThrow();

    initiator.dispose();
    initiator.dispose();

    expect(held.every((secret) => secret.every((byte) => byte === 0))).toBe(true);
  } finally {
    keyPairs.mockRestore();
  }
});
