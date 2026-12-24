/**
 * Settings → Constellations' defaults as one Host keeps them (`constellation.*` Host Settings):
 * what each picker shows for a stored selection, and what a pick stores. Pure, so it is tested.
 */
import type { ConstellationSettings, HarnessSelection } from "@polaris/protocol";
import type { RequestInput } from "../../../../shared/contract.ts";
import type { Plain } from "../../../store/plain.ts";
import { type Choice, effortLabel, prettyModel } from "./reviewer.ts";

export type Selection = Plain<HarnessSelection>;

type Draft = { -readonly [K in keyof Selection]: Selection[K] };

export type HostDefaults = Plain<ConstellationSettings>;

/** One setting the user changed. */
export type DefaultChange = Plain<RequestInput<"constellation.defaults.change">["change"]>;

/** The settings that hold a Harness, Model and effort. */
export type SelectionKey = "backend" | "ui" | "defaults" | "inspector" | "navigatorLead";

/** What the chips show: null (Automatic) while the Host's selection names no Harness. */
export const choiceOf = (selection: Selection | null | undefined): Choice | null =>
  selection?.harness === undefined
    ? null
    : {
        harness: selection.harness,
        model: selection.model ?? null,
        effort: selection.effort ?? null,
      };

/**
 * The selection a pick stores. Fast mode and Daybreak, which the chips don't offer, stay while
 * the Harness and Model do; they belong to that Model.
 */
export const selectionOf = (
  choice: Choice | null,
  held: Selection | null | undefined
): Selection | null => {
  if (choice === null) return null;
  const before = choiceOf(held);

  const next: Draft = { harness: choice.harness };

  if (choice.model !== null) next.model = choice.model;

  if (choice.effort !== null) next.effort = choice.effort;

  if (held == null || before?.harness !== choice.harness || before.model !== choice.model)
    return next;

  if (held.serviceTier !== undefined) next.serviceTier = held.serviceTier;

  if (held.daybreak !== undefined) next.daybreak = held.daybreak;

  return next;
};

/** What the Host's selection holds that the chips can't show: "Also set: Fast mode"; or null. */
export const alsoSet = (selection: Selection | null | undefined): string | null => {
  if (selection == null) return null;
  const { harness, model, effort } = selection;

  const parts = [
    harness === undefined && model !== undefined ? prettyModel(model) : null,
    harness === undefined && effort !== undefined ? effortLabel(effort) : null,
    selection.serviceTier === "priority" ? "Fast mode" : null,
    selection.daybreak === true ? "Daybreak" : null,
  ].filter((part) => part !== null);

  return parts.length === 0 ? null : `Also set: ${parts.join(" · ")}`;
};

/** The Harness a kind of task starts on; null when the Lead's decides. */
export const startsOn = (host: HostDefaults, role: "backend" | "ui"): string | null =>
  (host[role] ?? host.defaults)?.harness ?? null;
