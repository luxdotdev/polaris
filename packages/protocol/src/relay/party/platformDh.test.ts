import { expect, test } from "bun:test";
import curve from "noise-handshake/dh";
import {
  acceptHandshake,
  generateStaticKeyPair,
  readRecord,
  RelayChannelError,
  RelayInitiator,
  type RelaySession,
} from "./channel.ts";

const failure = (session: Promise<RelaySession>) =>
  session.catch((error) => (error instanceof RelayChannelError ? error.reason : null));

const exchange = async (deriveReply?: (secret: Uint8Array) => Promise<Uint8Array>) => {
  const host = generateStaticKeyPair();
  const device = generateStaticKeyPair();
  let derivations = 0;

  const initiator = await RelayInitiator.withDh(
    {
      publicKey: device.publicKey,
      derive: async (peer) => {
        derivations++;
        const secret = curve.dh(peer, device);

        return derivations === 1 || !deriveReply ? secret : deriveReply(secret);
      },
    },
    host.publicKey
  );

  const { reply } = acceptHandshake(host, initiator.init, () => true);

  return { initiator, reply, derivations: () => derivations };
};

test("a tampered sealed KEM ciphertext is rejected before the platform key derives se", async () => {
  const { initiator, reply, derivations } = await exchange();
  const { body } = readRecord(reply);
  // The sealed KEM ciphertext follows the responder's 32-byte ephemeral.
  body[32] = (body[32] ?? 0) ^ 1;
  const afterInit = derivations();
  expect(await failure(initiator.finish(reply))).toBe("decrypt-failed");
  expect(derivations()).toBe(afterInit);
});

test("disposal during platform DH refuses the reply and wipes the late result", async () => {
  const pending = Promise.withResolvers<Uint8Array>();
  const started = Promise.withResolvers<Uint8Array>();

  const { initiator, reply } = await exchange((secret) => {
    started.resolve(secret);

    return pending.promise;
  });

  const session = initiator.finish(reply);
  const secret = await started.promise;
  initiator.dispose();
  pending.resolve(secret);
  expect(await failure(session)).toBe("decrypt-failed");
  expect(secret.every((byte) => byte === 0)).toBe(true);
});
