/**
 * Tiers turned off on this phone, kept in device storage with the Hosts each has reached. A Host
 * that missed one (offline, or the app restarted) gets it once on its next read; an on never replays.
 */
import { Option, Schema } from "effect";
import type { PreferenceStorage } from "../../push/preference.ts";
import { ALL_TIERS, type TelemetryAction, type Tier } from "./actions.ts";

const Stored = Schema.Struct({
  usageMetrics: Schema.optional(Schema.Array(Schema.String)),
  crashReports: Schema.optional(Schema.Array(Schema.String)),
  cpuProfiles: Schema.optional(Schema.Array(Schema.String)),
});

/** Per tier turned off here: the Hosts it has reached. A tier absent has no off to replay. */
type Stored = typeof Stored.Type;

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Stored));

export interface OffIntent {
  /** Resolves once the stored intent is loaded; a damaged value counts as none. Await it first. */
  readonly loaded: Promise<void>;
  /** The tiers turned off here that have not reached `hostId` yet. */
  readonly pending: (hostId: string) => ReadonlyArray<Tier>;
  /** Records what `action` chose, and the Hosts it reached. */
  readonly record: (action: TelemetryAction, reached: ReadonlyArray<string>) => void;
  /** `tiers` reached `hostId` by replay. */
  readonly delivered: (hostId: string, tiers: ReadonlyArray<Tier>) => void;
}

const offTiers = (action: TelemetryAction): ReadonlyArray<Tier> => {
  if (action.kind === "turnOff") return ALL_TIERS;

  if (action.kind === "off") return action.tiers;

  return action.kind === "tier" && !action.on ? [action.tier] : [];
};

export const createOffIntent = (storage: PreferenceStorage): OffIntent => {
  let state: Stored = {};

  const loaded = storage.load().then(
    (raw) => {
      if (raw !== null) state = Option.getOrElse(decode(raw), (): Stored => ({}));
    },
    () => undefined
  );

  const save = (next: Stored) => {
    state = next;
    void storage.save(JSON.stringify(next)).catch(() => undefined);
  };

  return {
    loaded,
    pending: (hostId) => ALL_TIERS.filter((tier) => state[tier]?.includes(hostId) === false),
    record: (action, reached) => {
      const next = { ...state };

      if (action.kind === "tier" && action.on) delete next[action.tier];

      for (const tier of offTiers(action)) next[tier] = [...reached];

      if (action.kind !== "dismiss") save(next);
    },
    delivered: (hostId, tiers) => {
      const next = { ...state };

      for (const tier of tiers) {
        const reached = next[tier];

        if (reached !== undefined) next[tier] = [...reached, hostId];
      }

      save(next);
    },
  };
};
