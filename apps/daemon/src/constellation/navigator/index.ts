/** The Navigator, a session above the Lead (ADR 0124): its start, its release and its budget. */
import { type ConstellationCommand, type ConstellationId, SessionId } from "@polaris/protocol";
import { Predicate } from "effect";

export { navigatedLeads } from "./budget.ts";

export { withNavigatorRelease } from "./release.ts";

type Plan = Extract<ConstellationCommand, { _tag: "Plan" }>;

export type NavigatorStart = Plan & { readonly start: NonNullable<Plan["start"]> };

/** A Plan start with the Navigator toggle on (ADR 0124); `on` is read as the start is prepared. */
export const navigatorStarts = (
  command: ConstellationCommand,
  on: boolean
): command is NavigatorStart =>
  on && Predicate.isTagged(command, "Plan") && command.start !== undefined;

/** The Lead a Navigator's start creates: one per Constellation, so a replay names the same one. */
export const navigatorLeadId = (id: ConstellationId) => SessionId.make(`${id}:lead`);

/** The start and the Lead's brief load on the first Navigator start, not with the Daemon. */
export const loadNavigatorStart = () => import("./start.ts");
