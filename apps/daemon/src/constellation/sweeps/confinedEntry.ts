/**
 * The entry rule of `Constellations.command` and `resolve` (V-428, V-429): checked on the
 * latest fold before any preparation, resolve, disk or store read that depends on the target.
 */
import type { ConstellationCommand } from "@polaris/protocol";
import { Effect } from "effect";
import type { ConstellationBinding } from "../../engine/constellation.inputs.ts";
import type { ReadModel } from "../../store/model.ts";
import { finding, refusal } from "../decision.ts";
import {
  CONFINED_LEAD_REFUSAL,
  confinedBinding,
  confinedCommandRefusal,
  leadAsPairRefusal,
} from "./leadConfinement.ts";

/** The one answer a confined caller gets: no graph, no revision, nothing about the target. */
export const CONFINED_REJECTION = refusal(undefined, [
  finding(CONFINED_LEAD_REFUSAL.code, CONFINED_LEAD_REFUSAL.message, CONFINED_LEAD_REFUSAL.fix),
]);

/**
 * Fails when `binding` may not issue `input`; without `input` (a name to resolve), when it is
 * confined at all. A pair placed on the Lead or a Subagent under it is refused here too.
 */
export const confinedEntry = (
  model: Pick<ReadModel, "constellations" | "sessions">,
  binding: ConstellationBinding,
  input?: ConstellationCommand
): Effect.Effect<void, typeof CONFINED_REJECTION> => {
  if (
    input === undefined
      ? confinedBinding(model, binding)
      : confinedCommandRefusal(model, input, binding) !== null
  )
    return Effect.fail(CONFINED_REJECTION);

  const record = input === undefined ? undefined : model.constellations.get(input.constellationId);
  const asPair = record === undefined ? null : leadAsPairRefusal(record, input!, model);

  return asPair === null
    ? Effect.void
    : Effect.fail(refusal(record, [finding(asPair.code, asPair.message, asPair.fix)]));
};
