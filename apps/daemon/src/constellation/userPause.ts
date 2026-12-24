/** Authority over a pause belongs to the owner, not a Teammate acting through a Share. */
import type { Actor, AttemptId, ConstellationCommand, Constellation } from "@polaris/protocol";
import { Effect, Match, Predicate } from "effect";
import type { ConstellationBinding } from "../engine/constellation.inputs.ts";
import type { ConstellationRecord } from "../store/constellation.ts";
import { finding, refusal } from "./decision.ts";

const isOwner = (byUser: boolean, actor: Actor | null | undefined): boolean =>
  byUser && actor == null;

export const isOwnerBinding = (binding: ConstellationBinding): boolean =>
  binding.kind === "user" && isOwner(true, binding.actor);

/** Legacy messages with no recorded sender never acquire pause authority. */
export const isOwnerMessage = (
  message: { readonly by?: string | null; readonly actor?: Actor | null } | undefined
): boolean => isOwner(message?.by === "user", message?.actor);

/** Only an Attempt the owner sent back during this pause may start its first Turn. */
export const pauseHoldsStartup = (graph: Constellation, id: AttemptId) =>
  graph.state === "paused" && graph.pausedStarts?.includes(id) !== true;

/** Why `binding` may not end this Constellation's pause; null when it isn't paused or it may. */
export const userPauseRefusal = (
  { name, state, pausedBy }: Constellation,
  binding: ConstellationBinding
) => {
  if (state !== "paused" || isOwnerBinding(binding)) return null;

  if (pausedBy === "lead" && binding.kind === "session") return null;

  const message = Match.value(pausedBy).pipe(
    Match.when(
      "user",
      () => `The user paused Constellation "${name}": only the user can resume it`
    ),
    Match.when("lead", () => `A Teammate cannot end the pause of Constellation "${name}"`),
    Match.orElse(
      () =>
        `Constellation "${name}" was paused before Polaris recorded who paused it: only the user can resume it`
    )
  );

  return {
    code: "E-AUTHORITY",
    message,
    fix: `Leave it paused; ask the ${binding.kind === "user" ? "owner" : "user"} to resume it from the Constellation view if work must go on.`,
  };
};

/** Work like Dispatch waits through a Lead's own pause too; the user can review directly. */
export const sendBackPauseRefusal = (
  graph: Constellation,
  binding: ConstellationBinding,
  command: ConstellationCommand
) =>
  graph.state === "paused" &&
  !isOwnerBinding(binding) &&
  Predicate.isTagged(command, "Review") &&
  Predicate.isTagged(command.action, "SendBack")
    ? (userPauseRefusal(graph, binding) ?? {
        code: "E-STATE",
        message: "Cannot SendBack a paused Constellation",
        fix: "Resume the Constellation before sending the Attempt back.",
      })
    : null;

/** Read a Dispatch or paused SendBack receipt without preparing a second worker. */
export const replayPreparedCommand = Effect.fnUntraced(function* <E>(
  record: ConstellationRecord | undefined,
  binding: ConstellationBinding,
  command: ConstellationCommand,
  hasReceipt: Effect.Effect<boolean, E>
) {
  const paused = record === undefined ? null : sendBackPauseRefusal(record.graph, binding, command);

  if (paused === null && !Predicate.isTagged(command, "Dispatch")) return false;
  const replay = yield* hasReceipt.pipe(Effect.orElseSucceed(() => false));

  if (paused === null || replay) return replay;

  return yield* refusal(record, [finding(paused.code, paused.message, paused.fix)]);
});
