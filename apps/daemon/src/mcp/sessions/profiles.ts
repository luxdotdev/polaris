import {
  type DeveloperMode,
  ProfileError,
  type SessionId,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect } from "effect";
import type { HeldRefusal } from "../../constellation/sweeps/index.ts";
import type { TraceSessions, TraceStore } from "../../traces/index.ts";
import type { Profiles } from "../../traces/profiles/index.ts";
import { ProfileRefusal, type ProfileSessionTools } from "../tools/profile.ts";

const selfOff = () =>
  new ProfileRefusal({
    code: "E-DEVELOPER-MODE",
    message:
      "Self-profiling the Daemon is available only from the Polaris Workspace while Developer Mode is on.",
    fix: "Use command, process or attach for this checkout, or ask the user to turn on Developer Mode in Settings from the Polaris Workspace.",
  });

const missingSession = () =>
  new ProfileError({
    code: "E-PROFILE-NOT-FOUND",
    message: "The agent session or checkout is unavailable.",
    fix: "Select an existing agent session in this checkout.",
  });

export const sessionProfileTools = (
  profiles: Profiles["Service"],
  sessions: TraceSessions["Service"],
  traces: TraceStore["Service"],
  developerMode?: Effect.Effect<DeveloperMode>,
  /** Why a session may not read Polaris's own traces now: a pair of running paired Sweeps. */
  held: (sessionId: SessionId) => Effect.Effect<HeldRefusal | null> = () => Effect.succeed(null)
): ProfileSessionTools => {
  const selfReadable = (workspaceId: WorkspaceId) =>
    developerMode === undefined
      ? Effect.succeed(false)
      : Effect.map(
          developerMode,
          (mode) =>
            mode.effective &&
            mode.polarisWorkspaceId !== null &&
            mode.polarisWorkspaceId === workspaceId
        );

  const checkSelf = Effect.fnUntraced(function* (id: SessionId, workspaceId: WorkspaceId) {
    const alone = yield* held(id);

    if (alone !== null) return yield* new ProfileRefusal({ code: "E-SWEEP-INDEPENDENT", ...alone });

    if (!(yield* selfReadable(workspaceId))) return yield* selfOff();
  });

  const selfGate = Effect.fnUntraced(function* (id: SessionId) {
    const ctx = yield* sessions.session(id).pipe(Effect.mapError(missingSession));
    yield* checkSelf(id, ctx.workspaceId);
  });

  return {
    capture: profiles.capture,
    attach: profiles.attach,
    selfGate,
    self: Effect.fnUntraced(function* (id, seconds) {
      yield* selfGate(id);

      return yield* profiles.self(id, seconds, {
        beforeFinish: selfGate(id),
      });
    }),
    restart: profiles.restart,
    get: Effect.fnUntraced(function* (id, profileId) {
      let self = false;

      const detail = yield* profiles.get(id, profileId, {
        authorizeSelf: selfGate(id),
        onOrigin: (isSelf) => {
          self = isSelf;
        },
      });

      return { detail, self };
    }),
    overlapping: (id, profile) =>
      Effect.gen(function* () {
        const ctx = yield* sessions.session(id);
        const start = BigInt(Date.parse(profile.startedAt)) * 1_000_000n;
        const end = start + BigInt(Math.ceil(profile.durationMs * 1_000_000));

        return yield* traces.overlapping(ctx.checkout, start.toString(), end.toString());
      }).pipe(
        Effect.mapError(
          () =>
            new ProfileError({
              code: "E-PROFILE-UNAVAILABLE",
              message: "Overlapping traces couldn't be read.",
              fix: "Retry the profile read after checking the trace store.",
            })
        )
      ),
  };
};
