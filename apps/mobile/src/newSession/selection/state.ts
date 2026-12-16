/**
 * A new session's selection as one state (ENG-1662): each Host's Harness report, probe and pinned
 * Harness, and each Host and Harness's Model listing and pick. `step` is its only writer.
 */
import type { HarnessKind, HostHarnesses, Model, ReasoningEffort } from "@polaris/protocol";
import type { HarnessOption, LastUsed, NotReadyHarness } from "../harness.ts";

export type HarnessLoad =
  | { readonly kind: "loading" }
  | {
      readonly kind: "loaded";
      readonly options: ReadonlyArray<HarnessOption>;
      /** Each Harness that isn't ready, with its reason and its fix on the Host. */
      readonly notReady: ReadonlyArray<NotReadyHarness>;
    }
  | { readonly kind: "failed"; readonly message: string };

export const LOADING: HarnessLoad = { kind: "loading" };

/** What the selection reads of a Host: its connection and what its sessions last ran. */
export interface HostFacts {
  readonly hostId: string;
  readonly hostName: string;
  readonly connected: boolean;
  /** When each Harness last ran a session there. */
  readonly lastUsed: LastUsed;
  /** The Model each Harness's newest session there ran; null or absent when it named none. */
  readonly lastModel: ReadonlyMap<string, string | null>;
}

/** A `harness.availability` ask in flight; only the answer carrying its id is taken. */
export interface Probe {
  readonly id: number;
  /** Check again asked for this probe: the Daemon probes afresh instead of reading its cache. */
  readonly refresh: boolean;
}

export interface HostEntry {
  readonly facts: HostFacts;
  /** This Host's report; "loading" until it answers. */
  readonly load: HarnessLoad;
  /** The Harness its report defaults to, fixed when the report arrives. */
  readonly fallback: HarnessKind | null;
  /** The Harness the user tapped, or picked a Model or effort on; null before any. */
  readonly pinned: HarnessKind | null;
  readonly probe: Probe | null;
  /** Check again was tapped while no probe could start: this Host's next probe takes it. */
  readonly refreshWanted: boolean;
}

/** "unknown" is a Harness never asked: it has no entry. */
export type ListingStatus = "unknown" | "pending" | "listed" | "unlisted" | "failed";

export interface Listing {
  readonly hostId: string;
  readonly harness: HarnessKind;
  readonly status: Exclude<ListingStatus, "unknown">;
  /** The Models listed, else the ones this Host listed last; empty when it never said. */
  readonly models: ReadonlyArray<Model>;
  /** The `harness.models` ask in flight while pending; only its answer is taken. */
  readonly request: number | null;
}

export interface ModelPick {
  readonly daybreak: boolean;
  /** None yet (undefined), the Harness's default (null), or a Model. */
  readonly model: Model | null | undefined;
  /** Null: the Model's default. */
  readonly effort: ReasoningEffort | null;
}

export const NO_PICK: ModelPick = { model: undefined, effort: null, daybreak: false };

export interface Selection {
  /** The Host the screen is on. */
  readonly current: string | null;
  /** The first Host it opened on, where `opensOn` applies. */
  readonly opening: string | null;
  readonly opensOn: HarnessKind | null;
  readonly hosts: ReadonlyMap<string, HostEntry>;
  /** By `keyOf` Host and Harness. */
  readonly listings: ReadonlyMap<string, Listing>;
  readonly picks: ReadonlyMap<string, ModelPick>;
  /** The last id given to a probe or a Models ask. */
  readonly seq: number;
}

export const keyOf = (hostId: string, harness: HarnessKind) => `${hostId}\u0000${harness}`;

export const emptySelection = (opensOn: HarnessKind | null = null): Selection => ({
  current: null,
  opening: null,
  opensOn,
  hosts: new Map(),
  listings: new Map(),
  picks: new Map(),
  seq: 0,
});

/** Everything that changes the selection. Taps name the Host and Harness they were shown on. */
export type SelectionEvent =
  /** The screen's Host as the feed has it now; null without one. */
  | { readonly type: "host"; readonly host: HostFacts | null }
  /** The Host API was replaced (the app's connections changed). */
  | { readonly type: "api" }
  | {
      readonly type: "report";
      readonly hostId: string;
      readonly probe: number;
      readonly report: HostHarnesses;
    }
  | {
      readonly type: "report-failed";
      readonly hostId: string;
      readonly probe: number;
      readonly message: string;
    }
  | {
      readonly type: "listed";
      readonly hostId: string;
      readonly harness: HarnessKind;
      readonly request: number;
      readonly models: ReadonlyArray<Model>;
    }
  | {
      readonly type: "listing-failed";
      readonly hostId: string;
      readonly harness: HarnessKind;
      readonly request: number;
    }
  | { readonly type: "harness"; readonly hostId: string; readonly harness: HarnessKind }
  | {
      readonly type: "pick";
      readonly hostId: string;
      readonly harness: HarnessKind;
      readonly model: Model | null;
      readonly effort: ReasoningEffort | null;
    }
  | {
      readonly type: "daybreak";
      readonly hostId: string;
      readonly harness: HarnessKind;
      readonly shown: Model;
      readonly on: boolean;
    }
  /** Check again. */
  | { readonly type: "refresh"; readonly hostId: string };

/** A call the state says is in flight; whoever runs it answers with an event carrying `id`. */
export type HostRequest =
  | {
      readonly kind: "availability";
      readonly id: number;
      readonly hostId: string;
      readonly refresh: boolean;
    }
  | {
      readonly kind: "models";
      readonly id: number;
      readonly hostId: string;
      readonly harness: HarnessKind;
    };

/** Every probe and Models ask awaiting its answer. */
export const requestsOf = (state: Selection): ReadonlyArray<HostRequest> => [
  ...[...state.hosts.values()].flatMap((entry): ReadonlyArray<HostRequest> =>
    entry.probe === null
      ? []
      : [
          {
            kind: "availability",
            id: entry.probe.id,
            hostId: entry.facts.hostId,
            refresh: entry.probe.refresh,
          },
        ]
  ),
  ...[...state.listings.values()].flatMap((listing): ReadonlyArray<HostRequest> =>
    listing.request === null
      ? []
      : [
          {
            kind: "models",
            id: listing.request,
            hostId: listing.hostId,
            harness: listing.harness,
          },
        ]
  ),
];
