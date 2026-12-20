/** WebAuthn's JSON option forms (Level 3) as Schemas, free of the browser's types. */
import { Schema } from "effect";

/** A credential to exclude or allow; its transports are hints, so they're dropped. */
const Descriptor = Schema.Struct({ id: Schema.String, type: Schema.Literal("public-key") });

const UserVerification = Schema.Literals(["required", "preferred", "discouraged"]);

/** PublicKeyCredentialCreationOptionsJSON, the fields a browser acts on. */
export const CreationOptionsJSON = Schema.Struct({
  rp: Schema.Struct({ id: Schema.optionalKey(Schema.String), name: Schema.String }),
  user: Schema.Struct({ id: Schema.String, name: Schema.String, displayName: Schema.String }),
  challenge: Schema.String,
  pubKeyCredParams: Schema.Array(
    Schema.Struct({ type: Schema.Literal("public-key"), alg: Schema.Number })
  ),
  timeout: Schema.optionalKey(Schema.Number),
  excludeCredentials: Schema.optionalKey(Schema.Array(Descriptor)),
  authenticatorSelection: Schema.optionalKey(
    Schema.Struct({
      authenticatorAttachment: Schema.optionalKey(Schema.Literals(["platform", "cross-platform"])),
      residentKey: Schema.optionalKey(Schema.Literals(["discouraged", "preferred", "required"])),
      requireResidentKey: Schema.optionalKey(Schema.Boolean),
      userVerification: Schema.optionalKey(UserVerification),
    })
  ),
  attestation: Schema.optionalKey(Schema.Literals(["none", "indirect", "direct", "enterprise"])),
});

export type CreationOptionsJSON = typeof CreationOptionsJSON.Type;

/** PublicKeyCredentialRequestOptionsJSON, the fields a browser acts on. */
export const RequestOptionsJSON = Schema.Struct({
  challenge: Schema.String,
  rpId: Schema.optionalKey(Schema.String),
  timeout: Schema.optionalKey(Schema.Number),
  allowCredentials: Schema.optionalKey(Schema.Array(Descriptor)),
  userVerification: Schema.optionalKey(UserVerification),
});

export type RequestOptionsJSON = typeof RequestOptionsJSON.Type;
