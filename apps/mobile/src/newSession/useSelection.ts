/**
 * A new session's Harness and Model over the selection reducer (ENG-1662): this hook only feeds
 * events in (the Host's feed, a replaced Host API, answers, taps) and hands out what `view` derives.
 */
import type { HarnessKind, Model, ReasoningEffort } from "@polaris/protocol";
import { useEffect, useState } from "react";
import { modelsFor, rememberModels } from "../composer/modelNames.ts";
import type { NewSessionApi } from "./api.ts";
import type { HarnessOption } from "./harness.ts";
import { failureText, lastUsedHarnesses, lastUsedModel, type SheetHost } from "./model.ts";
import {
  cardsOn,
  emptySelection,
  type HarnessLoad,
  harnessOn,
  type HostFacts,
  type HostRequest,
  loadOn,
  modelOn,
  type ModelView,
  requestsOf,
  type Selection,
  type SelectionEnv,
  type SelectionEvent,
  step,
} from "./selection/index.ts";

export interface HarnessChoice {
  /** The current Host's report; "loading" until that Host answers, never another Host's. */
  readonly load: HarnessLoad;
  readonly loadedFor: string | null;
  readonly harness: HarnessKind | null;
  /** The Harness cards under the composer: up to three, the chosen one always among them. */
  readonly cards: ReadonlyArray<HarnessOption>;
  /** Each Harness's Model, as its card shows and a tap on it selects. */
  readonly modelOf: (kind: HarnessKind) => ModelView;
  /** The chosen Harness's Model, which the chip shows and Send carries; null without a Harness. */
  readonly chosen: ModelView | null;
  /** The chosen Harness's last-used Model may yet be listed: Send waits. */
  readonly awaitingModel: boolean;
  readonly setHarness: (harness: HarnessKind) => void;
  /** Picks a Model (null: the default) and effort on the Harness shown, which it then holds. */
  readonly pick: (model: Model | null, effort: ReasoningEffort | null) => void;
  readonly setDaybreak: (on: boolean) => void;
  /** Asks the Host to probe its Harnesses again ("Check again"). */
  readonly refresh: () => void;
}

const ENV: SelectionEnv = { cached: (hostId, harness) => modelsFor(hostId, harness, []) };

const factsOf = (host: SheetHost): HostFacts => {
  const lastUsed = lastUsedHarnesses(host);

  return {
    hostId: host.hostId,
    hostName: host.hostName,
    connected: host.connected,
    lastUsed,
    lastModel: new Map([...lastUsed.keys()].map((kind) => [kind, lastUsedModel(host, kind)])),
  };
};

type Tell = (event: SelectionEvent) => void;

/** Asks one Host for its report; a call that throws fails like one that rejects. */
const probeHost = async (
  api: NewSessionApi,
  request: Extract<HostRequest, { readonly kind: "availability" }>,
  tell: Tell
) => {
  const { hostId, id } = request;

  try {
    const report = await api.availability(hostId, request.refresh);

    tell({ type: "report", hostId, probe: id, report });
  } catch (failure) {
    tell({ type: "report-failed", hostId, probe: id, message: failureText(failure) });
  }
};

/** Asks one Harness for its Models; a call that throws is a failed listing, never an exception. */
const listModels = async (
  api: NewSessionApi,
  request: Extract<HostRequest, { readonly kind: "models" }>,
  tell: Tell
) => {
  const { hostId, harness, id } = request;

  try {
    const answer = await api.models(hostId, harness);

    tell({ type: "listed", hostId, harness, request: id, models: answer.models });
  } catch {
    tell({ type: "listing-failed", hostId, harness, request: id });
  }
};

/** Runs one ask on the Host API; its answer is the event that carries the ask's id. */
const run = (api: NewSessionApi, request: HostRequest, tell: Tell) =>
  request.kind === "availability" ? probeHost(api, request, tell) : listModels(api, request, tell);

/** The state with this render's Host and Host API fed in; the same object when neither changed. */
const fedWith = (state: Selection, host: SheetHost | null, replaced: boolean): Selection => {
  const on = step(state, { type: "host", host: host === null ? null : factsOf(host) }, ENV);

  return replaced ? step(on, { type: "api" }, ENV) : on;
};

export const useSelection = (
  api: NewSessionApi,
  host: SheetHost | null,
  /** Opens on this Harness when the first Host lists it, ready or not; else the default. */
  opensOn?: HarnessKind
): HarnessChoice => {
  const [kept, setState] = useState(() => emptySelection(opensOn ?? null));
  const [seenApi, setSeenApi] = useState(api);
  const state = fedWith(kept, host, seenApi !== api);
  // Each ask goes out once, on the Host API of the render that sends it.
  const [sent] = useState(() => new Set<number>());

  if (seenApi !== api) setSeenApi(api);

  if (state !== kept) setState(state);

  useEffect(() => {
    const tell = (event: SelectionEvent) => setState((was) => step(was, event, ENV));

    for (const request of requestsOf(state)) {
      if (sent.has(request.id)) continue;
      sent.add(request.id);
      void run(api, request, tell);
    }
  }, [state, sent, api]);

  const [remembered] = useState(() => new WeakSet<ReadonlyArray<Model>>());

  // Only a listing the state took is kept for other screens: a retired ask's late answer never is.
  useEffect(() => {
    for (const listing of state.listings.values()) {
      if (listing.status !== "listed" || remembered.has(listing.models)) continue;
      remembered.add(listing.models);
      rememberModels(listing.hostId, listing.harness, listing.models);
    }
  }, [state.listings, remembered]);

  const hostId = host?.hostId ?? null;
  const harness = harnessOn(state, hostId);
  const modelOf = (kind: HarnessKind) => modelOn(state, hostId, kind, host?.capabilities);
  const chosen = harness === null ? null : modelOf(harness);

  const tell = (event: SelectionEvent) => setState((was) => step(was, event, ENV));

  return {
    load: loadOn(state, hostId),
    loadedFor: state.current,
    harness,
    cards: cardsOn(state, hostId),
    modelOf,
    chosen,
    awaitingModel: chosen?.awaiting ?? false,
    setHarness: (kind) => {
      if (hostId !== null) tell({ type: "harness", hostId, harness: kind });
    },
    pick: (model, effort) => {
      if (hostId !== null && harness !== null)
        tell({ type: "pick", hostId, harness, model, effort });
    },
    setDaybreak: (on) => {
      const shown = chosen?.sheet.model;

      if (hostId !== null && harness !== null && shown != null)
        tell({ type: "daybreak", hostId, harness, shown, on });
    },
    refresh: () => {
      if (hostId !== null) tell({ type: "refresh", hostId });
    },
  };
};
