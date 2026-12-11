/**
 * "Profile ‹service› for 5 s" per Agent Session and target (`service:pid`), kept outside the
 * sidebar in `@polaris/view-state`'s keyed action store so a tab switch never forgets a 5 s
 * capture in flight or drops its refusal, plus the pure view over attach and restart together
 * (ADR 0145, 15-2).
 */
import type { Profile } from "@polaris/protocol";
import {
  type ActionSnapshot,
  type ActionState,
  createActionStore,
  type Outcome,
} from "@polaris/view-state";
import { Data, Option } from "effect";
import { useSyncExternalStore } from "react";
import type { IpcError } from "../../../../../shared/api.ts";
import type { RestartTarget } from "../../model/profile/restart.ts";
import type { Restart } from "../../model/profile/restarts.ts";
import type { TracesSessionKey } from "../../model/session.ts";

export const attaches = createActionStore<Profile, IpcError>({
  defect: () => ({
    code: "Unavailable",
    message: "The profile request could not reach this host.",
  }),
});

export const attachKey = (at: TracesSessionKey, target: RestartTarget) =>
  `${at.hostKey}\u0000${at.sessionId}\u0000${target.service}:${target.pid}`;

export const useAttach = (
  at: TracesSessionKey,
  target: RestartTarget | null
): ActionSnapshot<Profile, IpcError> | null => {
  const key = target === null ? null : attachKey(at, target);

  return useSyncExternalStore(attaches.subscribe, () => (key === null ? null : attaches.get(key)));
};

/** Runs a 5 s capture for `target`, opening the Profile if it succeeded and wasn't forgotten. */
export const runAttach = async (
  at: TracesSessionKey,
  target: RestartTarget,
  task: () => Promise<Outcome<Profile, IpcError>>,
  opened: (profile: Profile) => void
) => {
  const outcome = await attaches.run(attachKey(at, target), task);

  if (Option.isSome(outcome) && outcome.value.ok) opened(outcome.value.value);

  return outcome;
};

/** Clears a settled attach (done or failed) for `target` when Restart takes over. */
export const resetAttach = (at: TracesSessionKey, target: RestartTarget) =>
  attaches.reset(attachKey(at, target));

/** Forgets every session's attach state; tests share this store. */
export const resetAttaches = () => attaches.clear();

export type ProfileAlert = Data.TaggedEnum<{
  None: Record<never, never>;
  Attach: Record<never, never>;
  Restart: Record<never, never>;
}>;

export const ProfileAlert = Data.taggedEnum<ProfileAlert>();

export interface ProfileActionsInput {
  readonly attach: ActionState;
  readonly restart: Restart["kind"];
  readonly connected: boolean;
  readonly canAttach: boolean;
}

export interface ProfileActionsView {
  readonly attachDisabled: boolean;
  readonly attachRecording: boolean;
  readonly restartDisabled: boolean;
  readonly restartPending: boolean;
  readonly alert: ProfileAlert;
}

const alertOf = (input: ProfileActionsInput): ProfileAlert => {
  if (input.attach === "pending" || input.restart === "pending") return ProfileAlert.None();

  if (input.canAttach && input.attach === "failed") return ProfileAlert.Attach();

  if (input.restart === "refused" && input.attach === "idle") return ProfileAlert.Restart();

  return ProfileAlert.None();
};

/** Decides both buttons' enabled/busy state and which single alert (at most one) shows. */
export const profileActionsViewOf = (input: ProfileActionsInput): ProfileActionsView => {
  const busy = input.attach === "pending" || input.restart === "pending";

  return {
    attachDisabled: !input.connected || busy,
    attachRecording: input.attach === "pending",
    restartDisabled: !input.connected || busy,
    restartPending: input.restart === "pending",
    alert: alertOf(input),
  };
};
