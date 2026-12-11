/**
 * What the sidebar's Profiles tab shows (15-1, ADR 0145): one decision over the Host's support,
 * the recordings read, an open Profile and the restart target's read, so a read in flight is never
 * mistaken for "no trace" and the hint and the list's own lines never stack.
 */
import type { Profile, ProfilesSnapshot, TraceDetail } from "@polaris/protocol";
import { Data } from "effect";
import type { IpcError } from "../../../../../shared/api.ts";
import type { Loaded } from "../../data/hooks.tsx";
import { restartTarget, type RestartTarget } from "../../model/profile/restart.ts";

/** The trace Restart and Profile act on, as read: the open one, else the newest. */
export type TargetRead = Data.TaggedEnum<{
  Reading: Record<never, never>;
  /** No trace, or none whose spans name a process. */
  None: Record<never, never>;
  Failed: { readonly error: IpcError };
  Found: { readonly target: RestartTarget };
}>;

export const TargetRead = Data.taggedEnum<TargetRead>();

/** Folds the open trace, the newest listing and the newest trace's read into one target read. */
export const targetReadOf = (
  open: TraceDetail | null,
  newest: Loaded<{ readonly traces: ReadonlyArray<unknown> }>,
  loaded: Loaded<TraceDetail>
): TargetRead => {
  const found = (detail: TraceDetail) => {
    const target = restartTarget(detail);

    return target === null ? TargetRead.None() : TargetRead.Found({ target });
  };

  if (open !== null) return found(open);

  if (newest.status === "failed") return TargetRead.Failed({ error: newest.error });

  if (newest.status === "loading") return TargetRead.Reading();

  if (newest.value.traces.length === 0) return TargetRead.None();

  if (loaded.status === "failed") return TargetRead.Failed({ error: loaded.error });

  return loaded.status === "ready" ? found(loaded.value) : TargetRead.Reading();
};

/** Above the recordings: the two buttons, why there are none, or nothing. */
export type ProfileActions = Data.TaggedEnum<{
  Nothing: Record<never, never>;
  Buttons: { readonly target: RestartTarget };
  TargetFailed: { readonly error: IpcError };
}>;

export const ProfileActions = Data.taggedEnum<ProfileActions>();

export type ProfileRecords = Data.TaggedEnum<{
  Reading: Record<never, never>;
  Failed: { readonly error: IpcError };
  /** None yet; `hint` says Restart needs a trace, in the same line. */
  NoProfiles: { readonly hint: boolean };
  Recordings: { readonly profiles: ReadonlyArray<Profile> };
}>;

export const ProfileRecords = Data.taggedEnum<ProfileRecords>();

export type ProfileListView = Data.TaggedEnum<{
  Unavailable: { readonly reason: string };
  Shown: { readonly actions: ProfileActions; readonly records: ProfileRecords };
}>;

export const ProfileListView = Data.taggedEnum<ProfileListView>();

export interface ProfileListInput {
  readonly unavailable: string | null;
  readonly snapshot: Loaded<ProfilesSnapshot>;
  readonly open: boolean;
  readonly target: TargetRead;
}

const recordsOf = (snapshot: Loaded<ProfilesSnapshot>, hint: boolean): ProfileRecords => {
  if (snapshot.status === "loading") return ProfileRecords.Reading();

  if (snapshot.status === "failed") return ProfileRecords.Failed({ error: snapshot.error });

  const { profiles } = snapshot.value;

  return profiles.length === 0
    ? ProfileRecords.NoProfiles({ hint })
    : ProfileRecords.Recordings({ profiles });
};

/** A missing target needs explaining only once the list has settled with nothing recorded. */
const actionsOf = (input: ProfileListInput, recorded: boolean): ProfileActions =>
  TargetRead.$match(input.target, {
    Found: ({ target }) => ProfileActions.Buttons({ target }),
    Failed: ({ error }) =>
      input.snapshot.status !== "ready" || recorded
        ? ProfileActions.Nothing()
        : ProfileActions.TargetFailed({ error }),
    Reading: () => ProfileActions.Nothing(),
    None: () => ProfileActions.Nothing(),
  });

export const profileListOf = (input: ProfileListInput): ProfileListView => {
  if (input.unavailable !== null) return ProfileListView.Unavailable({ reason: input.unavailable });

  const listed = input.snapshot.status === "ready" && input.snapshot.value.profiles.length > 0;
  const recorded = listed || input.open;
  const hint = !input.open && TargetRead.$is("None")(input.target);

  return ProfileListView.Shown({
    actions: actionsOf(input, recorded),
    records: recordsOf(input.snapshot, hint),
  });
};
