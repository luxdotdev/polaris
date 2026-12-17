import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { webAppHostRegistrationMessage } from "@polaris/protocol";
import { type Accounts, randomNoiseKey } from "../testing/harness.ts";

export const testHost = (accounts: Accounts, personId: string) => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const { x: key } = publicKey.export({ format: "jwk" });

  if (!key) throw new Error("Expected an Ed25519 key");

  // Compute the wire address independently of the server's relayAddress helper.
  const relayAddress = createHash("sha256")
    .update(Buffer.from(key, "base64url"))
    .digest()
    .subarray(0, 16)
    .toString("base64url");

  const hostId: string = crypto.randomUUID();

  const data = {
    v: 1,
    hostId,
    name: "Studio",
    relayAddress,
    relayUrl: "wss://relay.example/v1",
    noiseKey: randomNoiseKey(),
    issuer: accounts.origin,
    personId,
    protocolVersion: 1,
    daemonVersion: "1.2.3",
    issuedAt: new Date().toISOString(),
  };

  const signed = (changes: Partial<typeof data> = {}) => {
    const registration = JSON.stringify({ ...data, ...changes }, null, 2);

    const sig = sign(null, webAppHostRegistrationMessage(registration), privateKey).toString(
      "base64url"
    );

    return { key, registration, sig };
  };

  return {
    ...data,
    signed,
    key,
    sign: (message: Uint8Array) => sign(null, message, privateKey).toString("base64url"),
  };
};
