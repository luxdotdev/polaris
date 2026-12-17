/**
 * What Account Settings reads: `GET /v1/account` (agreed with ENG-1702's server work), decoded at
 * the boundary. Times are ISO 8601.
 */
import { Option, Schema } from "effect";

export const Passkey = Schema.Struct({
  passkeyId: Schema.String,
  name: Schema.String,
  createdAt: Schema.String,
  lastUsedAt: Schema.NullOr(Schema.String),
});

export type Passkey = typeof Passkey.Type;

/** A browser key registered for the Web App (README, Revocation). */
export const Browser = Schema.Struct({
  browserId: Schema.String,
  deviceName: Schema.String,
  createdAt: Schema.String,
  lastStatementAt: Schema.NullOr(Schema.String),
  current: Schema.Boolean,
});

export type Browser = typeof Browser.Type;

export const SignInKind = Schema.Literals(["desktop", "mobile", "web-app", "browser"]);

export type SignInKind = typeof SignInKind.Type;

/** One session on this server: a Desktop App, a Mobile App, the Web App or this page's browser. */
export const SignIn = Schema.Struct({
  id: Schema.String,
  kind: SignInKind,
  deviceName: Schema.NullOr(Schema.String),
  method: Schema.Literals(["github", "passkey"]),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  current: Schema.Boolean,
});

export type SignIn = typeof SignIn.Type;

/** The fields of `WebAppHostListing` this page shows. */
export const BoundHost = Schema.Struct({
  hostId: Schema.String,
  name: Schema.String,
  noiseKey: Schema.String,
  daemonVersion: Schema.String,
  registeredAt: Schema.String,
  lastSeenAt: Schema.NullOr(Schema.String),
});

export type BoundHost = typeof BoundHost.Type;

export const Account = Schema.Struct({
  personId: Schema.String,
  login: Schema.String,
  name: Schema.NullOr(Schema.String),
  avatarUrl: Schema.NullOr(Schema.String),
  /** Whether a Host was ever bound: then a new passkey needs an existing one, and the last stays. */
  hasBoundHost: Schema.Boolean,
  passkeys: Schema.Array(Passkey),
  hosts: Schema.Array(BoundHost),
  browsers: Schema.Array(Browser),
  signIns: Schema.Array(SignIn),
});

export type Account = typeof Account.Type;

export const decodeAccount = Schema.decodeUnknownOption(Account);

const decodeRefusal = Schema.decodeUnknownOption(Schema.Struct({ _tag: Schema.String }));

/** The `_tag` of a response's JSON error body, or none when the body isn't one. */
export const refusalOf = async (response: Response) =>
  Option.map(decodeRefusal(await response.json().catch(() => null)), (refusal) => refusal._tag);
