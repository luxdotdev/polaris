import { Schema } from "effect";
import { Profile, ProfileDetail, ProfileError, ProfileId } from "@polaris/protocol";

export const ProfileJob = Schema.Struct({
  root: Schema.String,
  checkout: Schema.String,
  active: Schema.Array(Schema.String),
  maxBytes: Schema.Number,
  maxAgeMs: Schema.Number,
  now: Schema.Number,
  operation: Schema.Literals(["list", "start", "complete", "get", "discard"]),
  id: Schema.String,
  profile: Schema.optionalKey(Profile),
  /** Daemon-side marker written on `start` for in-process self-profiles. */
  self: Schema.optionalKey(Schema.Boolean),
  /** Whether `list` and `get` may return self-marked recordings. Defaults to false. */
  includeSelf: Schema.optionalKey(Schema.Boolean),
});

export type ProfileJob = typeof ProfileJob.Type;

export const ProfileChanged = Schema.Struct({ changed: Schema.Literal(true) });

export const ProfileReply = Schema.Union([
  Schema.Struct({
    profiles: Schema.Array(Profile),
    selfIds: Schema.optionalKey(Schema.Array(ProfileId)),
  }),
  Schema.Struct({ ...ProfileDetail.fields, self: Schema.optionalKey(Schema.Boolean) }),
  Schema.Struct({ selfRefused: Schema.Literal(true) }),
  Schema.Struct({ profile: Profile }),
  Schema.Struct({
    error: Schema.Struct({
      code: ProfileError.fields.code,
      message: Schema.String,
      fix: Schema.String,
    }),
  }),
]);

export type ProfileReply = typeof ProfileReply.Type;
