/**
 * Each Harness's Models on a Host, asked once per screen: the cards, the model chip and the first
 * send all read this one listing, so a card names the Model a tap selects and Send dispatches.
 */
import type { HarnessKind, Model } from "@polaris/protocol";
import { modelsFor, rememberModels } from "../composer/modelNames.ts";
import type { NewSessionApi } from "./api.ts";

export interface Listing {
  /** The Models listed, else the ones this Host listed last; empty when it never said. */
  readonly models: ReadonlyArray<Model>;
  /** The Host has answered (or refused); until then a last-used Model may still be on its way. */
  readonly answered: boolean;
}

export interface ModelListing {
  /** Asks for each Harness not yet asked on this Host; a repeat asks nothing. */
  readonly ensure: (hostId: string, kinds: ReadonlyArray<HarnessKind>) => void;
  readonly get: (hostId: string, kind: HarnessKind) => Listing;
  readonly subscribe: (listener: () => void) => () => void;
  /** Changes on every answer, for `useSyncExternalStore`. */
  readonly version: () => number;
}

const keyOf = (hostId: string, kind: HarnessKind) => `${hostId}\u0000${kind}`;

export const modelListing = (api: Pick<NewSessionApi, "models">): ModelListing => {
  const entries = new Map<string, Listing>();
  const listeners = new Set<() => void>();
  let version = 0;

  const settle = (hostId: string, kind: HarnessKind, listed: ReadonlyArray<Model>) => {
    rememberModels(hostId, kind, listed);
    entries.set(keyOf(hostId, kind), { models: modelsFor(hostId, kind, listed), answered: true });
    version += 1;

    for (const listener of listeners) listener();
  };

  return {
    ensure: (hostId, kinds) => {
      for (const kind of kinds) {
        if (entries.has(keyOf(hostId, kind))) continue;
        entries.set(keyOf(hostId, kind), { models: modelsFor(hostId, kind, []), answered: false });
        // A Harness that won't list its Models still starts on its default.
        void api
          .models(hostId, kind)
          .then((answer) => settle(hostId, kind, answer.models))
          .catch(() => settle(hostId, kind, []));
      }
    },
    get: (hostId, kind) =>
      entries.get(keyOf(hostId, kind)) ?? { models: modelsFor(hostId, kind, []), answered: false },
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    version: () => version,
  };
};

/** The pick on the model sheet: none yet (undefined), the Harness's default (null), or a Model. */
export type ModelPick = Model | null | undefined;

/**
 * The Model a Harness starts on, for its card, the chip and StartSession alike: the sheet's pick,
 * else the Model the Host's last session on it ran when listed, else the default (null).
 */
export const startModel = (listing: Listing, lastUsed: string | null, pick: ModelPick) => {
  if (pick !== undefined) return pick;

  return listing.models.find((m) => m.id === lastUsed) ?? null;
};

/** Send waits: a last-used Model may yet be listed, and starting on the default would differ. */
export const awaitingModel = (listing: Listing, lastUsed: string | null, pick: ModelPick) =>
  pick === undefined &&
  !listing.answered &&
  lastUsed !== null &&
  startModel(listing, lastUsed, pick) === null;
