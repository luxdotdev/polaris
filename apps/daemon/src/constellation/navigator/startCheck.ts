import { type ConstellationCommand, ConstellationSettings } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import type { ConstellationBinding } from "../../engine/constellation.inputs.ts";
import type { ReadModel } from "../../store/model.ts";
import { ASK_PARENT_TO_START } from "../../subagents/admission.ts";
import { constellationRoleFinding, finding, refusal } from "../decision.ts";
import { getDefaults } from "../defaults.ts";
import { type SeatServices, selectLeadSeat } from "./selection.ts";

const subagentRoleRefusal = () =>
  refusal(undefined, [
    finding(
      "E-SUBAGENT-DEPTH",
      "A Polaris Subagent can't take part in a Constellation (depth limit 1).",
      ASK_PARENT_TO_START
    ),
  ]);

/** A start needs a live Lead in its registered Workspace, on a Harness that can lead. */
export const validateGraphSession = Effect.fnUntraced(function* (
  model: ReadModel,
  binding: ConstellationBinding,
  input: ConstellationCommand
) {
  if (
    binding.kind === "session" &&
    model.sessions.get(binding.sessionId)?.session.subagent !== undefined
  )
    return yield* subagentRoleRefusal();

  if (!Predicate.isTagged(input, "Plan") || input.start === undefined) return;
  const record = model.constellations.get(input.constellationId);
  const lead = model.sessions.get(input.start.leadSessionId);

  if (lead?.session.subagent !== undefined) return yield* subagentRoleRefusal();

  if (
    !model.workspaces.has(input.start.workspaceId) ||
    lead?.session.workspaceId !== input.start.workspaceId ||
    lead.session.state === "archived" ||
    (binding.kind === "session" && binding.sessionId !== input.start.leadSessionId)
  )
    return yield* refusal(record, [
      finding(
        "E-LEAD",
        "Start requires a live lead in the registered workspace",
        "Omit start.workspaceId: plan starts in your own Workspace, led by your session."
      ),
    ]);

  const unsupported = constellationRoleFinding(lead.session.harness, "Lead");

  if (unsupported !== null) return yield* refusal(record, [unsupported]);
});

/** A start's settings, and the Lead seat a Navigator start picks before the graph exists. */
export const navigatorStartSettings = Effect.fnUntraced(function* (
  seatServices: SeatServices,
  before: ReadModel,
  binding: ConstellationBinding,
  input: ConstellationCommand
) {
  const start = Predicate.isTagged(input, "Plan") ? input.start : undefined;
  const defaults = start === undefined ? ConstellationSettings.make({}) : yield* getDefaults;
  const navigatorOn = start?.settings?.navigator ?? defaults.navigator ?? false;

  const source =
    start === undefined ? undefined : before.sessions.get(start.leadSessionId)?.session;

  const navigatorLead =
    navigatorOn &&
    source !== undefined &&
    source.workspaceId === start?.workspaceId &&
    source.state !== "archived" &&
    !before.constellations.has(input.constellationId) &&
    (binding.kind === "user" || binding.sessionId === source.id)
      ? yield* selectLeadSeat(
          seatServices,
          source,
          start.settings?.navigatorLead,
          defaults.navigatorLead
        )
      : null;

  return { defaults, navigatorOn, navigatorLead };
});
