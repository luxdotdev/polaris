/**
 * The known-answer handshake of ADR 0127: both halves of the relay channel run with the
 * vector's fixed randomness and must give its bytes. `polaris selftest` and the Mobile App's
 * check run it on their own libsodium; the test also checks it against a second implementation.
 */
import { acceptWithRandomness, InitiatorWithRandomness } from "./handshake.ts";
import { staticKeyPairFromSecret, type RelaySession } from "./record.ts";
import vector from "./vectors/ikhfs-mlkem768.json";

export const HANDSHAKE_VECTOR = vector;

const fromHex = (text: string): Uint8Array =>
  Uint8Array.from(text.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const differs = (what: string, actual: Uint8Array, expected: string): string | null =>
  toHex(actual) === expected ? null : `${what}: expected ${expected}, got ${toHex(actual)}`;

interface VectorRecord {
  readonly plaintext: string;
  readonly record: string;
}

/** Seals each plaintext on `from` and opens the vector's record on `to`. */
const recordFailures = (
  what: string,
  from: RelaySession,
  to: RelaySession,
  records: ReadonlyArray<VectorRecord>
): ReadonlyArray<string | null> =>
  records.flatMap(({ plaintext, record }, i) => [
    differs(
      `${what} record ${i + 1}`,
      from.seal(fromHex(plaintext))[0] ?? new Uint8Array(),
      record
    ),
    differs(`${what} record ${i + 1} opened`, to.open(fromHex(record)), plaintext),
  ]);

/** The first difference from the vector, or null when every byte matches. Throws nothing. */
export const handshakeKnownAnswer = (): string | null => {
  try {
    const host = staticKeyPairFromSecret(fromHex(vector.hostStatic));

    const initiator = new InitiatorWithRandomness(
      staticKeyPairFromSecret(fromHex(vector.deviceStatic)),
      host.publicKey,
      fromHex(vector.initPayload),
      {
        tag: fromHex(vector.tag),
        ephemeralSecret: fromHex(vector.deviceEphemeral),
        kemSeed: fromHex(vector.kemSeed),
      }
    );

    let payload = new Uint8Array();

    const accepted = acceptWithRandomness(
      host,
      initiator.init,
      (_device, sent) => ((payload = Uint8Array.from(sent)), true),
      { ephemeralSecret: fromHex(vector.hostEphemeral), kemMessage: fromHex(vector.kemMessage) }
    );

    const device = initiator.finish(accepted.reply);

    const failures = [
      differs("init", initiator.init, vector.init),
      differs("init payload", payload, vector.initPayload),
      differs("reply", accepted.reply, vector.reply),
      differs("device handshake hash", device.handshakeHash, vector.handshakeHash),
      differs("host handshake hash", accepted.session.handshakeHash, vector.handshakeHash),
      ...recordFailures("device to host", device, accepted.session, vector.deviceToHost),
      ...recordFailures("host to device", accepted.session, device, vector.hostToDevice),
    ];

    return failures.find((failure) => failure !== null) ?? null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};
