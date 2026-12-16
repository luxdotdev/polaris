/**
 * What the screen reads of the selection: a Host's Harness, its cards, and each Harness's Model as
 * its card, the chip, the sheet and Send all show it. Pure; nothing here is kept anywhere else.
 */
import type { Capability, HarnessKind, ModelId, ReasoningEffort } from "@polaris/protocol";
import { DaybreakChoice, daybreakChoiceOf } from "../../composer/modelSheet.ts";
import type { ModelSheetInput } from "../../composer/useModelSheet.ts";
import { cardOptions, MODEL_PENDING } from "../cards.ts";
import { type HarnessOption, shortlist } from "../harness.ts";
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
  /** Send waits while the Host may yet list the last-used Model. */
  readonly awaiting: boolean;
  readonly sheet: Pick<
    ModelSheetInput,
    "models" | "model" | "label" | "effort" | "daybreak" | "reselect"
  >;
  readonly command: {
    readonly model: ModelId | null;
    readonly effort: ReasoningEffort | null;
    readonly daybreak: boolean;
  };
}

const ANSWERED: ReadonlySet<ListingStatus> = new Set(["listed", "unlisted", "failed"]);

export const modelOn = (
  state: Selection,
  hostId: string | null,
  harness: HarnessKind,
  capabilities: ReadonlyArray<Capability> = []
): ModelView => {
  const key = hostId === null ? null : keyOf(hostId, harness);
  const listing = key === null ? undefined : state.listings.get(key);
  const pick = (key === null ? undefined : state.picks.get(key)) ?? NO_PICK;
  const facts = hostId === null ? undefined : state.hosts.get(hostId)?.facts;
  const lastUsed = facts?.lastModel.get(harness) ?? null;
  const status = listing?.status ?? "unknown";
  const models = listing?.models ?? [];

  const picked = pick.model ?? null;
  const wanted = pick.model === undefined ? lastUsed : (picked?.id ?? null);
  const row = models.find((m) => m.id === wanted);

  const awaiting =
    pick.model === undefined && !ANSWERED.has(status) && lastUsed !== null && row === undefined;

  // Cached rows can identify a last-used Model or a pick, but cannot confirm either default.
  const listed = status === "listed" ? models : [];
  const model = row ?? picked ?? shortlist(harness, listed).top.find((m) => m.isDefault) ?? null;
  const confirmed = model !== null && listed.includes(model) ? model.defaultEffort : null;

  const effort =
    [pick.effort, confirmed].find((e) => e !== null && model?.efforts.includes(e)) ?? null;

  const daybreak = daybreakChoiceOf({ harness, capabilities, model, on: pick.daybreak });

  return {
    status,
    awaiting,
    sheet: {
      // A row tapped while waiting stays checked even if the reply omits it.
      models: picked !== null && row === undefined ? [picked, ...models] : models,
      model,
      reselect: picked === null,
      daybreak,
      label: awaiting ? MODEL_PENDING : (model?.name ?? "Default"),
      effort,
    },
    command: {
      model: model?.id ?? null,
      effort,
      daybreak: DaybreakChoice.$is("Offered")(daybreak) && daybreak.on,
    },
  };
};
