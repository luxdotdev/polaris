/**
 * What the open Profile's body shows (15-3, ADR 0145): one decision over the recording's status,
 * the read of its profile and the Host's Connection State, so the header's "recording failed"
 * never sits above a chart or a reading skeleton.
 */
import type { ConnectionState, Profile, ProfileDetail } from "@polaris/protocol";
import { Data } from "effect";
import type { Loaded } from "../../data/hooks.tsx";

export type ProfileBodyView = Data.TaggedEnum<{
  /** The process is still running; its profile is written when it stops. */
  Recording: Record<never, never>;
  Reading: Record<never, never>;
  /** The read waits for the Host to come back, in its own Connection State; nothing failed. */
  Away: { readonly state: Exclude<ConnectionState, "connected"> };
  Failed: { readonly message: string; readonly fix: string | undefined };
  Chart: { readonly detail: ProfileDetail };
}>;

export const ProfileBodyView = Data.taggedEnum<ProfileBodyView>();

export interface ProfileBodyInput {
  readonly status: Profile["status"];
  readonly loaded: Loaded<ProfileDetail>;
  readonly connection: ConnectionState;
}

/** Shown for a recording the Daemon marked failed when no read said more. */
export const RECORDING_FAILED = "This recording failed before its profile was written";

const read = (input: ProfileBodyInput): ProfileBodyView => {
  const { loaded } = input;

  if (loaded.status === "failed")
    return ProfileBodyView.Failed({ message: loaded.error.message, fix: loaded.error.fix });

  if (loaded.status === "ready") return ProfileBodyView.Chart({ detail: loaded.value });

  return input.connection === "connected"
    ? ProfileBodyView.Reading()
    : ProfileBodyView.Away({ state: input.connection });
};

export const profileBodyOf = (input: ProfileBodyInput): ProfileBodyView => {
  if (input.status === "recording") return ProfileBodyView.Recording();

  if (input.status === "completed") return read(input);

  // A failed recording has no chart to show, whatever a read of it answered.
  return input.loaded.status === "failed"
    ? ProfileBodyView.Failed({ message: input.loaded.error.message, fix: input.loaded.error.fix })
    : ProfileBodyView.Failed({ message: RECORDING_FAILED, fix: undefined });
};
