import { describe, expect, test } from "bun:test";
import Noise from "noise-handshake";
import {
  acceptHandshake,
  generateStaticKeyPair,
  INIT_RECORD_BYTES,
  RelayChannelError,
  RelayInitiator,
  REPLY_RECORD_BYTES,
  staticKeyPairFromSecret,
} from "./channel.ts";
import { HfsInitiator, HfsResponder } from "./hfs.ts";
import {
  referenceHandshake,
  referenceRecord,
  type ReferenceInput,
} from "./hfsReference.testing.ts";
import { mlKem768, type Kem } from "./kem.ts";
import { handshakeKnownAnswer } from "./knownAnswer.ts";
import acvp from "./vectors/acvp-mlkem768.json";
import vector from "./vectors/ikhfs-mlkem768.json";

const PROLOGUE = new TextEncoder().encode("polaris-relay-e2e/3");

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

const unhex = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(Buffer.from(text, "hex"));

const record = (type: number, tag: Uint8Array, body: Uint8Array): Uint8Array =>
  Uint8Array.from([type, ...tag, ...body]);

const reason = (run: () => void): RelayChannelError["reason"] | "no error" => {
  try {
    run();
  } catch (error) {
    if (error instanceof RelayChannelError) return error.reason;
    throw error;
  }

  return "no error";
};

const flipped = (bytes: Uint8Array, at: number): Uint8Array => {
  const out = bytes.slice();
  out[at] = (out[at] ?? 0) ^ 1;

  return out;
};

const vectorInput: ReferenceInput = {
  prologue: new TextEncoder().encode(vector.prologue),
  tag: unhex(vector.tag),
  deviceStatic: unhex(vector.deviceStatic),
  hostStatic: unhex(vector.hostStatic),
  deviceEphemeral: unhex(vector.deviceEphemeral),
  hostEphemeral: unhex(vector.hostEphemeral),
  kemSeed: unhex(vector.kemSeed),
  kemMessage: unhex(vector.kemMessage),
  initPayload: unhex(vector.initPayload),
};

describe("the hybrid handshake's known answer", () => {
  test("the relay channel reproduces the committed vector on libsodium", () => {
    expect(handshakeKnownAnswer()).toBeNull();
  });

  test("an implementation on other primitives gives the vector byte for byte", () => {
    const reference = referenceHandshake(vectorInput);

    expect(hex(reference.init)).toBe(vector.init);
    expect(hex(reference.reply)).toBe(vector.reply);
    expect(hex(reference.handshakeHash)).toBe(vector.handshakeHash);
    expect(hex(reference.deviceToHostKey)).toBe(vector.deviceToHostKey);
    expect(hex(reference.hostToDeviceKey)).toBe(vector.hostToDeviceKey);

    const sealed = (key: string, records: ReadonlyArray<{ readonly plaintext: string }>) =>
      records.map(({ plaintext }, n) =>
        hex(referenceRecord(unhex(key), n, vectorInput.tag, unhex(plaintext)))
      );

    expect(sealed(vector.deviceToHostKey, vector.deviceToHost)).toEqual(
      vector.deviceToHost.map((entry) => entry.record)
    );
    expect(sealed(vector.hostToDeviceKey, vector.hostToDevice)).toEqual(
      vector.hostToDevice.map((entry) => entry.record)
    );
  });

  test.each(["zero-kem-secret", "zero-ee", "zero-es"] as const)(
    "the transport keys change when the input is replaced: %s",
    (fault) => {
      const broken = referenceHandshake(vectorInput, fault);

      expect(hex(broken.deviceToHostKey)).not.toBe(vector.deviceToHostKey);
      expect(hex(broken.hostToDeviceKey)).not.toBe(vector.hostToDeviceKey);
    }
  );
});

describe("ML-KEM-768 against other implementations", () => {
  test("NIST ACVP key generation", () => {
    const { d, z, ek, dk } = acvp.keyGen;
    const pair = mlKem768.keygen(unhex(d + z));

    expect(hex(pair.encapsulationKey)).toBe(ek);
    expect(hex(pair.decapsulationKey)).toBe(dk);
  });

  test("NIST ACVP encapsulation", () => {
    const { ek, m, c, k } = acvp.encapsulation;
    const sealed = mlKem768.encapsulate(unhex(ek), unhex(m));

    expect(hex(sealed.ciphertext)).toBe(c);
    expect(hex(sealed.sharedSecret)).toBe(k);
  });

  test("Web Crypto decapsulates the vector's ciphertext to the same secret", async () => {
    const seed = unhex(vector.kemSeed);

    const sealed = mlKem768.encapsulate(
      mlKem768.keygen(seed).encapsulationKey,
      unhex(vector.kemMessage)
    );

    const key = await crypto.subtle.importKey("raw-seed", seed, "ML-KEM-768", false, [
      "decapsulateBits",
    ]);

    const secret = await crypto.subtle.decapsulateBits(
      "ML-KEM-768",
      key,
      Uint8Array.from(sealed.ciphertext)
    );

    expect(hex(new Uint8Array(secret))).toBe(hex(sealed.sharedSecret));
  });
});

describe("the hybrid handshake on the wire", () => {
  test("an init is 1,305 bytes plus its payload and a reply 1,161", () => {
    const host = generateStaticKeyPair();
    const bare = new RelayInitiator(generateStaticKeyPair(), host.publicKey);

    const carrying = new RelayInitiator(
      generateStaticKeyPair(),
      host.publicKey,
      new Uint8Array(1024)
    );

    expect(INIT_RECORD_BYTES).toBe(1305);
    expect(REPLY_RECORD_BYTES).toBe(1161);
    expect(bare.init.byteLength).toBe(1305);
    expect(carrying.init.byteLength).toBe(1305 + 1024);
    expect(acceptHandshake(host, carrying.init, () => true).reply.byteLength).toBe(1161);
  });

  // Offsets into the record: header 9, then e, enc(ek), enc(s), enc(payload).
  test.each([
    ["the ephemeral key", 9],
    ["the ML-KEM key", 9 + 32 + 600],
    ["the static key", 9 + 1232 + 5],
    ["the payload", 9 + 1280 + 2],
    ["the payload's tag", 9 + 1296 + 3],
  ])("an init with a changed bit in %s gets no reply", (_what, at) => {
    const host = generateStaticKeyPair();

    const initiator = new RelayInitiator(
      generateStaticKeyPair(),
      host.publicKey,
      new Uint8Array(4)
    );

    expect(reason(() => acceptHandshake(host, flipped(initiator.init, at), () => true))).toBe(
      "decrypt-failed"
    );
  });

  test.each([
    ["the ephemeral key", 9],
    ["the ML-KEM ciphertext", 9 + 32 + 500],
    ["the final tag", 9 + 1136 + 1],
  ])("a reply with a changed bit in %s fails the device", (_what, at) => {
    const host = generateStaticKeyPair();
    const initiator = new RelayInitiator(generateStaticKeyPair(), host.publicKey);
    const { reply } = acceptHandshake(host, initiator.init, () => true);

    expect(reason(() => initiator.finish(flipped(reply, at)))).toBe("decrypt-failed");
  });

  test("a cut-off init or reply is refused as malformed", () => {
    const host = generateStaticKeyPair();
    const initiator = new RelayInitiator(generateStaticKeyPair(), host.publicKey);
    const { reply } = acceptHandshake(host, initiator.init, () => true);

    expect(reason(() => acceptHandshake(host, initiator.init.subarray(0, 1304), () => true))).toBe(
      "malformed"
    );
    expect(reason(() => initiator.finish(reply.subarray(0, 1160)))).toBe("malformed");
    expect(reason(() => initiator.finish(Uint8Array.from([...reply, 0])))).toBe("malformed");
  });

  test("a reply carrying another valid ciphertext than the secret the Host mixed fails the device", () => {
    const host = generateStaticKeyPair();
    const initiator = new RelayInitiator(generateStaticKeyPair(), host.publicKey);

    // A Host whose ciphertext encapsulates a different secret than the one it keys with.
    const swapped: Kem = {
      ...mlKem768,
      encapsulate: (ek, m) => ({
        ciphertext: mlKem768.encapsulate(
          ek,
          m.map((byte) => byte ^ 0xff)
        ).ciphertext,
        sharedSecret: mlKem768.encapsulate(ek, m).sharedSecret,
      }),
    };

    const responder = new HfsResponder(host, PROLOGUE, swapped);
    responder.readInit(initiator.init.subarray(9));
    const reply = record(2, initiator.tag, responder.reply().body);

    expect(reason(() => initiator.finish(reply))).toBe("decrypt-failed");
  });

  test("an ML-KEM key that fails FIPS 203's modulus check is refused, after the link check", () => {
    const host = generateStaticKeyPair();

    const overflowing: Kem = {
      ...mlKem768,
      keygen: (seed) => ({
        ...mlKem768.keygen(seed),
        encapsulationKey: new Uint8Array(1184).fill(0xff),
      }),
    };

    const init = () =>
      record(
        1,
        new Uint8Array(8),
        new HfsInitiator(
          generateStaticKeyPair(),
          host.publicKey,
          PROLOGUE,
          undefined,
          overflowing
        ).init()
      );

    expect(reason(() => acceptHandshake(host, init(), () => true))).toBe("malformed");
    expect(reason(() => acceptHandshake(host, init(), () => false))).toBe("not-linked");
  });
});

describe("older handshakes get no reply", () => {
  const classicInit = (prologue: string, hostStatic: Uint8Array, payload: Uint8Array) => {
    const initiator = new Noise("IK", true, generateStaticKeyPair());
    initiator.initialise(new TextEncoder().encode(prologue), hostStatic);

    return record(1, new Uint8Array(8).fill(9), initiator.send(payload));
  };

  test("a plain Noise IK init with prologue /2 is refused, whatever its length", () => {
    const host = generateStaticKeyPair();
    let asked = 0;
    const isLinked = () => ((asked += 1), true);

    expect(
      reason(() =>
        acceptHandshake(
          host,
          classicInit("polaris-relay-e2e/2", host.publicKey, new Uint8Array(0)),
          isLinked
        )
      )
    ).toBe("malformed");
    // Long enough to pass the length check, so it reaches the AEAD.
    expect(
      reason(() =>
        acceptHandshake(
          host,
          classicInit("polaris-relay-e2e/2", host.publicKey, new Uint8Array(1200)),
          isLinked
        )
      )
    ).toBe("decrypt-failed");
    expect(asked).toBe(0);
  });

  test("the hybrid pattern under prologue /2 is refused: the prologue is part of the keys", () => {
    const host = staticKeyPairFromSecret(unhex(vector.hostStatic));

    const old = new HfsInitiator(
      generateStaticKeyPair(),
      host.publicKey,
      new TextEncoder().encode("polaris-relay-e2e/2")
    );

    expect(
      reason(() => acceptHandshake(host, record(1, new Uint8Array(8), old.init()), () => true))
    ).toBe("decrypt-failed");
  });
});
