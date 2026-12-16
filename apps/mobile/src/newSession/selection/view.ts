/**
 * What the screen reads of the selection: a Host's Harness, its cards, and each Harness's Model as
 * its card, the chip, the sheet and Send all show it. Pure; nothing here is kept anywhere else.
 */
import type { HarnessKind, Model, ReasoningEffort } from "@polaris/protocol";
import { effortFor } from "../../composer/modelSheet.ts";
import { cardOptions, MODEL_PENDING } from "../cards.ts";
import { type HarnessOption, modelLabel, shortlist } from "../harness.ts";
import {
  type HarnessLoad,
  keyOf,
  type ListingStatus,
  LOADING,
  NO_PICK,
  type Selection,
} from "./state.ts";

/** The Host's report; "loading" until that Host answers, never another Host's. */
export const loadOn = (state: Selection, hostId: string | null): HarnessLoad =>
  (hostId === null ? undefined : state.hosts.get(hostId)?.load) ?? LOADING;

const optionsOn = (state: Selection, hostId: string | null): ReadonlyArray<HarnessOption> => {
  const load = loadOn(state, hostId);

  return load.kind === "loaded" ? load.options : [];
};

/**
 * The Harness a new session starts on: the pinned one while the Host lists it, ready or not (on the
 * first Host, the one the screen was opened on), else the report's default.
 */
export const harnessOn = (state: Selection, hostId: string | null): HarnessKind | null => {
  const entry = hostId === null ? undefined : state.hosts.get(hostId);

  if (entry === undefined || entry.load.kind !== "loaded") return null;
  const wanted = entry.pinned ?? (state.opening === hostId ? state.opensOn : null);

  return entry.load.options.some((o) => o.kind === wanted) ? wanted : entry.fallback;
};

/** The Harness cards: up to three, the chosen one always among them. */
export const cardsOn = (state: Selection, hostId: string | null): ReadonlyArray<HarnessOption> => {
  const entry = hostId === null ? undefined : state.hosts.get(hostId);

  return entry === undefined
    ? []
    : cardOptions(optionsOn(state, hostId), entry.facts.lastUsed, harnessOn(state, hostId));
};

/** The Harnesses whose Models the screen shows: the startable cards' and the chosen one's. */
export const listedOn = (state: Selection, hostId: string): ReadonlyArray<HarnessKind> => {
  const chosen = harnessOn(state, hostId);

  return [
    ...new Set([
      ...cardsOn(state, hostId)
        .filter((o) => o.startable)
        .map((o) => o.kind),
      ...(chosen === null ? [] : [chosen]),
    ]),
  ];
};

/** One Harness's Model on a Host, for its card, the chip, the sheet and StartSession alike. */
export interface ModelView {
  readonly status: ListingStatus;
  /** The sheet's rows: the Models listed, else the ones this Host listed last. */
  readonly models: ReadonlyArray<Model>;
  /** The Model Send carries: the pick, else the last-used one when listed; null is the default. */
  readonly model: Model | null;
  /** The effort Send carries and the sheet selects: one `model` takes; null with the default Model. */
  readonly effort: ReasoningEffort | null;
  /** Send waits: the last-used Model may yet be listed, and starting on the default would differ. */
  readonly awaiting: boolean;
  /** The card's caption and the chip's words. */
  readonly label: string;
  /** The row the sheet checks, the one `label` names; null while awaiting or while it reads "Default". */
  readonly checked: Model | null;
}

const ANSWERED: ReadonlySet<ListingStatus> = new Set(["listed", "unlisted", "failed"]);

export const modelOn = (
  state: Selection,
  hostId: string | null,
  harness: HarnessKind
): ModelView => {
  const key = hostId === null ? null : keyOf(hostId, harness);
  const listing = key === null ? undefined : state.listings.get(key);
  const pick = (key === null ? undefined : state.picks.get(key)) ?? NO_PICK;
  const facts = hostId === null ? undefined : state.hosts.get(hostId)?.facts;
  const lastUsed = facts?.lastModel.get(harness) ?? null;
  const status = listing?.status ?? "unknown";
  const models = listing?.models ?? [];

  // A row picked from an earlier listing is the Model of that id as the Host lists it now.
  const picked = pick.model ?? null;
  const wanted = pick.model === undefined ? lastUsed : (picked?.id ?? null);
  const model = models.find((m) => m.id === wanted) ?? picked;

  const awaiting =
    pick.model === undefined && !ANSWERED.has(status) && lastUsed !== null && model === null;

  // Send carries null for the default, so only a listing this Host just gave may name it.
  const named = status === "listed" ? models : [];

  return {
    status,
    models,
    model,
    effort: model === null ? null : effortFor(model, pick.effort),
    awaiting,
    label: awaiting ? MODEL_PENDING : modelLabel(harness, named, model),
    checked: awaiting
      ? null
      : (model ?? shortlist(harness, named).top.find((m) => m.isDefault) ?? null),
  };
};
