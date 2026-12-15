/** The chosen Host's Harnesses, loaded when the Host changes, and the chosen Harness's Model. */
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
  readonly load: HarnessLoad;
  readonly harness: HarnessKind | null;
  readonly setHarness: (harness: HarnessKind) => void;
  /** The Harness's Models; empty until they arrive or when it won't say. */
  readonly models: ReadonlyArray<Model>;
  /** Null: the Harness's default. Opens on the Model the Host's last session on it ran. */
  readonly model: Model | null;
  readonly setModel: (model: Model | null) => void;
  /** Each Harness's Models and the one it starts on, as its card shows (the chosen one's pick). */
  readonly modelsOf: (kind: HarnessKind) => ReadonlyArray<Model>;
  readonly modelFor: (kind: HarnessKind) => Model | null;
  /** Its last-used Model may yet be listed: Send waits rather than start on the default. */
  readonly awaitingModel: boolean;
  /** Null: the Model's default. */
  readonly effort: ReasoningEffort | null;
  readonly setEffort: (effort: ReasoningEffort | null) => void;
  /** Asks the Host to probe its Harnesses again ("Check again"). */
  readonly refresh: () => void;
}

export const useHarnessChoice = (
  api: NewSessionApi,
  host: SheetHost | null,
  listing: ModelListing,
  /** Opens on this Harness when the Host lists it, ready or not; else the default. */
  opensOn?: HarnessKind
): HarnessChoice => {
  const [load, setLoad] = useState<HarnessLoad>({ kind: "loading" });
  const [harness, setHarnessState] = useState<HarnessKind | null>(null);

  // The sheet's pick holds only for the Host and Harness it was made on.
  const [picked, setPicked] = useState<{
    readonly on: string;
    readonly model: ModelPick;
    readonly effort: ReasoningEffort | null;
  }>({ on: "", model: undefined, effort: null });

  // 0 reads the Daemon's cache; each "Check again" bumps it and asks for a fresh probe.
  const [probe, setProbe] = useState(0);
  const hostId = host?.hostId ?? null;
  const connected = host?.connected ?? false;
  // The Host's identity, not each feed update, decides when to ask again.
  const latestHost = useRef(host);

  latestHost.current = host;
  const opening = useRef(opensOn);

  useEffect(() => {
    const host = latestHost.current;

    if (host === null || !connected) return;
    let live = true;

    setLoad({ kind: "loading" });

    const ask = async () => {
      try {
        const report = await api.availability(host.hostId, probe > 0);
        const options = harnessOptions(report);

        if (!live) return;
        setLoad({ kind: "loaded", options, notReady: notReadyHarnesses(report, host.hostName) });
        const opens = options.find((o) => o.kind === opening.current)?.kind;

        opening.current = undefined;
        setHarnessState((chosen) => {
          if (opens !== undefined) return opens;

          return chosen !== null && options.some((o) => o.kind === chosen && o.startable)
            ? chosen
            : defaultHarness(options, lastUsedHarnesses(host));
        });
      } catch (failure) {
        if (live) setLoad({ kind: "failed", message: failureText(failure) });
      }
    };

    void ask();

    return () => {
      live = false;
    };
  }, [api, hostId, connected, probe]);

  useSyncExternalStore(listing.subscribe, listing.version);

  const on = `${hostId ?? ""}/${harness ?? ""}`;
  const pick = picked.on === on ? picked.model : undefined;
  const effort = picked.on === on ? picked.effort : null;

  const setModel = (model: Model | null) =>
    setPicked((was) => ({ on, model, effort: was.on === on ? was.effort : null }));

  const setEffort = (next: ReasoningEffort | null) =>
    setPicked((was) => ({ on, model: was.on === on ? was.model : undefined, effort: next }));

  const lastOf = (kind: HarnessKind) => (host === null ? null : lastUsedModel(host, kind));
  const listed = (kind: HarnessKind) => (hostId === null ? null : listing.get(hostId, kind));
  const modelsOf = (kind: HarnessKind) => listed(kind)?.models ?? [];

  const modelFor = (kind: HarnessKind) => {
    const of = listed(kind);

    return of === null ? null : startModel(of, lastOf(kind), kind === harness ? pick : undefined);
  };

  const chosenListing = harness === null ? null : listed(harness);

  const refresh = useCallback(() => setProbe((n) => n + 1), []);

  return {
    load,
    harness,
    setHarness: setHarnessState,
    models: harness === null ? [] : modelsOf(harness),
    model: harness === null ? null : modelFor(harness),
    setModel,
    modelsOf,
    modelFor,
    awaitingModel:
      harness !== null &&
      chosenListing !== null &&
      awaitingModel(chosenListing, lastOf(harness), pick),
    effort,
    setEffort,
    refresh,
  };
};
