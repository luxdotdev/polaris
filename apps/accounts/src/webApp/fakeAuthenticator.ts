import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

const hash = (data: string | Uint8Array) => createHash("sha256").update(data).digest();

interface Ceremony {
  readonly origin?: string;
  readonly rpId?: string;
  readonly userVerified?: boolean;
  readonly crossOrigin?: boolean;
  readonly counter?: number;
}

/** One test authenticator with a P-256 credential. Both ceremonies sign real WebAuthn bytes. */
export const fakeAuthenticator = (origin: string) => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { x, y } = publicKey.export({ format: "jwk" });

  if (!x || !y) throw new Error("Expected P-256 coordinates");

  const credential = randomBytes(32);
  const id = credential.toString("base64url");
  const fields = { id, rawId: id, type: "public-key", clientExtensionResults: {} } as const;
  let count = 0;

  // COSE EC2, ES256, P-256, x, y. The all-zero AAGUID precedes the two-byte credential length.
  const key = isoCBOR.encode(
    new Map<number, number | Uint8Array>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(x, "base64url")],
      [-3, Buffer.from(y, "base64url")],
    ])
  );

  const attested = Buffer.concat([
    Buffer.alloc(16),
    Buffer.from([0, credential.length]),
    credential,
    key,
  ]);

  const ceremony = (
    type: "webauthn.create" | "webauthn.get",
    challenge: string,
    opts: Ceremony
  ) => {
    const creating = type === "webauthn.create";

    const client = Buffer.from(
      JSON.stringify({
        type,
        challenge,
        origin: opts.origin ?? origin,
        crossOrigin: opts.crossOrigin ?? false,
      })
    );

    const flags = 0x01 | (opts.userVerified === false ? 0 : 0x04) | (creating ? 0x40 : 0);
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(opts.counter ?? (creating ? 0 : ++count));

    const authData = Buffer.concat([
      hash(opts.rpId ?? new URL(origin).hostname),
      Buffer.from([flags]),
      counter,
      ...(creating ? [attested] : []),
    ]);

    const signature = sign("sha256", Buffer.concat([authData, hash(client)]), privateKey);

    return { authData, signature, clientDataJSON: client.toString("base64url") };
  };

  const register = (challenge: string, opts: Ceremony = {}): RegistrationResponseJSON => {
    const { authData, signature, clientDataJSON } = ceremony("webauthn.create", challenge, opts);

    const attStmt = new Map<string, number | Uint8Array>([
      ["alg", -7],
      ["sig", signature],
    ]);

    const object = isoCBOR.encode(
      new Map<string, string | typeof attStmt | Uint8Array>([
        ["fmt", "packed"],
        ["authData", authData],
        ["attStmt", attStmt],
      ])
    );

    return {
      ...fields,
      response: { clientDataJSON, attestationObject: Buffer.from(object).toString("base64url") },
    };
  };

  const assert = (challenge: string, opts: Ceremony = {}): AuthenticationResponseJSON => {
    const { authData, signature, clientDataJSON } = ceremony("webauthn.get", challenge, opts);

    return {
      ...fields,
      response: {
        clientDataJSON,
        authenticatorData: authData.toString("base64url"),
        signature: signature.toString("base64url"),
      },
    };
  };

  return { id, register, assert };
};
