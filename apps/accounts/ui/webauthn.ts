/**
 * WebAuthn's JSON forms (Level 3) in browsers that lack `parseCreationOptionsFromJSON` and
 * `toJSON`: base64url fields to bytes on the way in, and back on the way out.
 */
import type { CreationOptionsJSON, RequestOptionsJSON } from "./webauthnJson.ts";

export { CreationOptionsJSON, RequestOptionsJSON } from "./webauthnJson.ts";

export const toBytes = (base64url: string) => {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");

  return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")), (c) =>
    c.charCodeAt(0)
  );
};

export const toBase64url = (buffer: ArrayBuffer | ArrayBufferView) => {
  const bytes =
    buffer instanceof ArrayBuffer
      ? new Uint8Array(buffer)
      : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
};

const descriptors = (
  list: ReadonlyArray<{ readonly id: string; readonly type: "public-key" }> | undefined
) => (list ?? []).map((item) => ({ type: item.type, id: toBytes(item.id) }));

/** Creation options as the server sent them (base64url) to what `credentials.create` takes. */
export const creationOptionsOf = (json: CreationOptionsJSON): CredentialCreationOptions => ({
  publicKey: {
    ...json,
    challenge: toBytes(json.challenge),
    user: { ...json.user, id: toBytes(json.user.id) },
    pubKeyCredParams: json.pubKeyCredParams.map((param) => ({ ...param })),
    excludeCredentials: descriptors(json.excludeCredentials),
  },
});

export const requestOptionsOf = (json: RequestOptionsJSON): CredentialRequestOptions => ({
  publicKey: {
    ...json,
    challenge: toBytes(json.challenge),
    allowCredentials: descriptors(json.allowCredentials),
  },
});

export interface AttestationParts {
  readonly clientDataJSON: ArrayBuffer;
  readonly attestationObject: ArrayBuffer;
  readonly getTransports?: () => ReadonlyArray<string>;
}

export interface AssertionParts {
  readonly clientDataJSON: ArrayBuffer;
  readonly authenticatorData: ArrayBuffer;
  readonly signature: ArrayBuffer;
  readonly userHandle: ArrayBuffer | null;
}

/** The parts of a PublicKeyCredential this page sends back. */
export interface CredentialParts {
  readonly id: string;
  readonly type: string;
  readonly rawId: ArrayBuffer;
  readonly authenticatorAttachment: string | null;
  readonly getClientExtensionResults: () => AuthenticationExtensionsClientOutputs;
  readonly response: AttestationParts | AssertionParts;
}

const attestationJSON = (response: AttestationParts) => ({
  clientDataJSON: toBase64url(response.clientDataJSON),
  attestationObject: toBase64url(response.attestationObject),
  transports: response.getTransports?.() ?? [],
});

const assertionJSON = (response: AssertionParts) => ({
  clientDataJSON: toBase64url(response.clientDataJSON),
  authenticatorData: toBase64url(response.authenticatorData),
  signature: toBase64url(response.signature),
  userHandle: response.userHandle === null ? null : toBase64url(response.userHandle),
});

/** A credential as RegistrationResponseJSON or AuthenticationResponseJSON. */
export const credentialJSON = (credential: CredentialParts) => ({
  id: credential.id,
  rawId: toBase64url(credential.rawId),
  type: credential.type,
  authenticatorAttachment: credential.authenticatorAttachment,
  clientExtensionResults: credential.getClientExtensionResults(),
  response:
    "attestationObject" in credential.response
      ? attestationJSON(credential.response)
      : assertionJSON(credential.response),
});

export type CredentialJSON = ReturnType<typeof credentialJSON>;
