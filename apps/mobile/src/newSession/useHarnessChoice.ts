/**
 * The chosen Host's Harnesses and each Harness's Model. Every piece of state is keyed by its Host,
 * and the picks by Host and Harness, so a card, the chip and StartSession read the same entry.
 */
import type { HarnessKind, Model, ReasoningEffort } from "@polaris/protocol";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { NewSessionApi } from "./api.ts";
import {
  defaultHarness,
  type HarnessOption,
  harnessOptions,
  type NotReadyHarness,
  notReadyHarnesses,
} from "./harness.ts";
import { failureText, lastUsedHarnesses, lastUsedModel, type SheetHost } from "./model.ts";
import { awaitingModel, type ModelListing, type ModelPick, startModel } from "./modelListing.ts";

export type HarnessLoad =
  | { readonly kind: "loading" }
  | {
      readonly kind: "loaded";
      readonly options: ReadonlyArray<HarnessOption>;
      /** Each Harness that isn't ready, with its reason and its fix on the Host. */
      readonly notReady: ReadonlyArray<NotReadyHarness>;
    }
  | { readonly kind: "failed"; readonly message: string };

export interface HarnessChoice {
  /** The current Host's report; "loading" until that Host answers, never another Host's. */
  readonly load: HarnessLoad;
  readonly harness: HarnessKind | null;
  readonly setHarness: (harness: HarnessKind) => void;
  /** The Harness's Models; empty until they arrive or when it won't say. */
  readonly models: ReadonlyArray<Model>;
  /** Null: the Harness's default. Opens on the Model the Host's last session on it ran. */
  readonly model: Model | null;
  readonly setModel: (model: Model | null) => void;
  /** Each Harness's Models and the one it starts on, as its card shows and a tap selects. */
  readonly modelsOf: (kind: HarnessKind) => ReadonlyArray<Model>;
  readonly modelFor: (kind: HarnessKind) => Model | null;
  /** Its last-used Model may yet be listed: the card says so rather than name the default. */
  readonly pendingFor: (kind: HarnessKind) => boolean;
  /** The chosen Harness's `pendingFor`: Send waits rather than start on the default. */
  readonly awaitingModel: boolean;
  /** Null: the Model's default. */
  readonly effort: ReasoningEffort | null;
  readonly setEffort: (effort: ReasoningEffort | null) => void;
  /** Asks the Host to probe its Harnesses again ("Check again"). */
  readonly refresh: () => void;
}

/** A Host's report and the Harness it defaults to, fixed when the report arrives. */
interface Availability {
  readonly hostId: string;
  readonly load: HarnessLoad;
  readonly fallback: HarnessKind | null;
}

interface Pick {
  readonly model: ModelPick;
  readonly effort: ReasoningEffort | null;
}

const NO_PICK: Pick = { model: undefined, effort: null };

const LOADING: HarnessLoad = { kind: "loading" };

const keyOf = (hostId: string, kind: HarnessKind) => `${hostId}\u0000${kind}`;

const withEntry = <V>(map: ReadonlyMap<string, V>, key: string, value: V) =>
  new Map(map).set(key, value);

/** The Harness a Host's report settles on: the explicit one while listed, ready or not, else its default. */
const chosenOn = (availability: Availability, wanted: HarnessKind | undefined) => {
  if (availability.load.kind !== "loaded") return null;

  return availability.load.options.some((o) => o.kind === wanted)
    ? (wanted ?? null)
    : availability.fallback;
};

/** Asks the Host for its report when it changes, connects again, or on "Check again". */
const useAvailability = (api: NewSessionApi, host: SheetHost | null, probe: number) => {
  const [availability, setAvailability] = useState<Availability | null>(null);
  const hostId = host?.hostId ?? null;
  const connected = host?.connected ?? false;
  // The Host's identity, not each feed update, decides when to ask again.
  const latestHost = useRef(host);

  latestHost.current = host;

  useEffect(() => {
    const host = latestHost.current;

    if (host === null || !connected) return;
    let live = true;

    const settle = (load: HarnessLoad, fallback: HarnessKind | null = null) => {
      if (live) setAvailability({ hostId: host.hostId, load, fallback });
    };

    const ask = async () => {
      try {
        const report = await api.availability(host.hostId, probe > 0);
        const options = harnessOptions(report);

        settle(
          { kind: "loaded", options, notReady: notReadyHarnesses(report, host.hostName) },
          defaultHarness(options, lastUsedHarnesses(host))
        );
      } catch (failure) {
        settle({ kind: "failed", message: failureText(failure) });
      }
    };

    settle(LOADING);
    void ask();

    return () => {
      live = false;
    };
  }, [api, hostId, connected, probe]);

  return availability !== null && availability.hostId === hostId
    ? availability
    : { hostId: hostId ?? "", load: LOADING, fallback: null };
};

export const useHarnessChoice = (
  api: NewSessionApi,
  host: SheetHost | null,
  listing: ModelListing,
  /** Opens on this Harness when the Host lists it, ready or not; else the default. */
  opensOn?: HarnessKind
): HarnessChoice => {
  // 0 reads the Daemon's cache; each "Check again" bumps it and asks for a fresh probe.
  const [probe, setProbe] = useState(0);
  const availability = useAvailability(api, host, probe);
  const hostId = host?.hostId ?? null;
  // Each Host's explicit Harness; the first Host it opens on starts with `opensOn`.
  const [explicit, setExplicit] = useState<ReadonlyMap<string, HarnessKind>>(new Map());
  const [opening, setOpening] = useState<string | null>(null);
  const [picks, setPicks] = useState<ReadonlyMap<string, Pick>>(new Map());

  if (opening === null && hostId !== null) setOpening(hostId);
  useSyncExternalStore(listing.subscribe, listing.version);

  const wanted =
    hostId === null
      ? undefined
      : (explicit.get(hostId) ?? (opening === hostId || opening === null ? opensOn : undefined));

  const harness = chosenOn(availability, wanted);

  const pickOf = (kind: HarnessKind) =>
    hostId === null ? NO_PICK : (picks.get(keyOf(hostId, kind)) ?? NO_PICK);

  const lastOf = (kind: HarnessKind) => (host === null ? null : lastUsedModel(host, kind));
  const listed = (kind: HarnessKind) => (hostId === null ? null : listing.get(hostId, kind));
  const modelsOf = (kind: HarnessKind) => listed(kind)?.models ?? [];

  const modelFor = (kind: HarnessKind) => {
    const of = listed(kind);

    return of === null ? null : startModel(of, lastOf(kind), pickOf(kind).model);
  };

  const pendingFor = (kind: HarnessKind) => {
    const of = listed(kind);

    return of !== null && awaitingModel(of, lastOf(kind), pickOf(kind).model);
  };

  const setPick = (change: (was: Pick) => Pick) => {
    if (hostId === null || harness === null) return;
    const key = keyOf(hostId, harness);

    setPicks((was) => withEntry(was, key, change(was.get(key) ?? NO_PICK)));
  };

  const setHarness = (kind: HarnessKind) => {
    if (hostId !== null) setExplicit((was) => withEntry(was, hostId, kind));
  };

  const refresh = useCallback(() => setProbe((n) => n + 1), []);

  return {
    load: availability.load,
    harness,
    setHarness,
    models: harness === null ? [] : modelsOf(harness),
    model: harness === null ? null : modelFor(harness),
    setModel: (model) => setPick((was) => ({ ...was, model })),
    modelsOf,
    modelFor,
    pendingFor,
    awaitingModel: harness !== null && pendingFor(harness),
    effort: harness === null ? null : pickOf(harness).effort,
    setEffort: (effort) => setPick((was) => ({ ...was, effort })),
    refresh,
  };
};
