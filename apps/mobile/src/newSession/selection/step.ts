/**
 * The selection's reducer (ENG-1662): every feed update, Host answer and tap is one event through
 * `step`. Answers carry the id of the ask they answer, so a late or superseded one changes nothing.
 */
import type { HarnessKind, Model } from "@polaris/protocol";
import { daybreakPin } from "../startSheetPin.ts";
import { defaultHarness, harnessOptions, notReadyHarnesses } from "../harness.ts";
import {
  type HostEntry,
  type HostFacts,
  keyOf,
  type Listing,
  LOADING,
  NO_PICK,
  type Selection,
  type SelectionEvent,
} from "./state.ts";
import { listedOn } from "./view.ts";

/** What `step` reads from outside the state. */
export interface SelectionEnv {
  /** The Models this Host's Harness listed last, to any screen; empty when it never said. */
  readonly cached: (hostId: string, harness: HarnessKind) => ReadonlyArray<Model>;
}

type Of<T extends SelectionEvent["type"]> = Extract<SelectionEvent, { readonly type: T }>;

const sameMap = <V>(a: ReadonlyMap<string, V>, b: ReadonlyMap<string, V>) =>
  a.size === b.size && [...a].every(([key, value]) => b.has(key) && b.get(key) === value);

const sameFacts = (a: HostFacts, b: HostFacts) =>
  a.hostId === b.hostId &&
  a.hostName === b.hostName &&
  a.connected === b.connected &&
  sameMap(a.lastUsed, b.lastUsed) &&
  sameMap(a.lastModel, b.lastModel);

const newHost = (facts: HostFacts): HostEntry => ({
  facts,
  load: LOADING,
  fallback: null,
  pinned: null,
  probe: null,
  refreshWanted: false,
});

const changeHost = (
  state: Selection,
  hostId: string,
  change: (was: HostEntry) => HostEntry
): Selection => {
  const was = state.hosts.get(hostId);

  return was === undefined
    ? state
    : { ...state, hosts: new Map(state.hosts).set(hostId, change(was)) };
};

/** Drops listings in `status`, a Host's or (null) every Host's, so they are asked for again. */
const forget = (state: Selection, hostId: string | null, status: Listing["status"]): Selection => {
  const kept = [...state.listings].filter(
    ([, listing]) => (hostId !== null && listing.hostId !== hostId) || listing.status !== status
  );

  return kept.length === state.listings.size ? state : { ...state, listings: new Map(kept) };
};

const forgetFailed = (state: Selection, hostId: string) => forget(state, hostId, "failed");

/** Retires the Models asks in flight: their connection is gone, so a late answer matches no ask. */
const retirePending = (state: Selection, hostId: string | null) => forget(state, hostId, "pending");

/** Asks the Host for its report. The refresh Check again left for this Host goes with this probe only. */
const probe = (state: Selection, hostId: string): Selection => {
  const id = state.seq + 1;

  return changeHost({ ...forgetFailed(state, hostId), seq: id }, hostId, (was) => ({
    ...was,
    load: LOADING,
    probe: { id, refresh: was.refreshWanted },
    refreshWanted: false,
  }));
};

/** The screen left its Host: a Models answer that comes while it is away is no longer waited for. */
const leave = (state: Selection): Selection =>
  state.current === null ? state : retirePending({ ...state, current: null }, state.current);

const onHost = (state: Selection, host: HostFacts | null): Selection => {
  if (host === null) return leave(state);
  const was = state.hosts.get(host.hostId);
  const here = state.current === host.hostId;

  if (here && was !== undefined && sameFacts(was.facts, host)) return state;
  const from = here ? state : leave(state);

  const next: Selection = {
    ...from,
    current: host.hostId,
    opening: state.opening ?? host.hostId,
    hosts: new Map(state.hosts).set(host.hostId, { ...(was ?? newHost(host)), facts: host }),
  };

  // The screen came to this Host, or it connected again: its report is asked for anew.
  if (host.connected)
    return here && was?.facts.connected === true ? next : probe(next, host.hostId);

  // It dropped: an answer still on its way, a report's or a listing's, is no longer this connection's.
  return changeHost(retirePending(next, host.hostId), host.hostId, (entry) => ({
    ...entry,
    probe: null,
  }));
};

/** A replaced Host API retries what failed on the old one and relists what it left pending. */
const onApi = (was: Selection): Selection => {
  const state = retirePending(was, null);
  const entry = state.current === null ? undefined : state.hosts.get(state.current);

  if (entry === undefined || !entry.facts.connected) return state;

  return entry.load.kind === "failed"
    ? probe(state, entry.facts.hostId)
    : forgetFailed(state, entry.facts.hostId);
};

const onReport = (state: Selection, event: Of<"report">): Selection => {
  if (state.hosts.get(event.hostId)?.probe?.id !== event.probe) return state;
  const options = harnessOptions(event.report);

  return changeHost(state, event.hostId, (was) => ({
    ...was,
    probe: null,
    load: {
      kind: "loaded",
      options,
      notReady: notReadyHarnesses(event.report, was.facts.hostName),
    },
    fallback: defaultHarness(options, was.facts.lastUsed),
  }));
};

const onReportFailed = (state: Selection, event: Of<"report-failed">): Selection =>
  state.hosts.get(event.hostId)?.probe?.id === event.probe
    ? changeHost(state, event.hostId, (was) => ({
        ...was,
        probe: null,
        load: { kind: "failed", message: event.message },
        fallback: null,
      }))
    : state;

/** The answer to the Models ask in flight; a Harness that lists none keeps what it listed last. */
const onListing = (state: Selection, event: Of<"listed"> | Of<"listing-failed">): Selection => {
  const key = keyOf(event.hostId, event.harness);
  const was = state.listings.get(key);

  if (was === undefined || was.request !== event.request) return state;
  const rows = event.type === "listed" ? event.models : [];
  const models = rows.length > 0 ? rows : was.models;
  const answered = rows.length > 0 ? "listed" : "unlisted";
  const status = event.type === "listed" ? answered : "failed";

  return {
    ...state,
    listings: new Map(state.listings).set(key, { ...was, status, models, request: null }),
  };
};

const pin = (state: Selection, hostId: string, harness: HarnessKind): Selection =>
  changeHost(state, hostId, (was) => ({ ...was, pinned: harness }));

/**
 * A Model or effort picked on a Harness is that Harness's pick, and holds the Harness too. An effort
 * carried over from another Model is kept only when this one takes it.
 */
const onPick = (state: Selection, event: Of<"pick">): Selection => {
  if (!state.hosts.has(event.hostId)) return state;
  const key = keyOf(event.hostId, event.harness);
  const { model } = event;
  const taken = model !== null && event.effort !== null && model.efforts.includes(event.effort);
  const daybreak = model?.daybreak === "available" && state.picks.get(key)?.daybreak === true;

  const picks = new Map(state.picks).set(key, {
    model,
    effort: taken ? event.effort : null,
    daybreak,
  });

  return pin({ ...state, picks }, event.hostId, event.harness);
};

/** A switch tap holds the Model it was offered on, even when that was the Host's default. */
const onDaybreak = (state: Selection, event: Of<"daybreak">): Selection => {
  const { hostId, harness, shown, on } = event;

  if (!state.hosts.has(hostId) || harness !== "codex" || shown.daybreak !== "available")
    return state;
  const key = keyOf(hostId, harness);
  const was = state.picks.get(key) ?? NO_PICK;
  const model = daybreakPin({ on, chosen: was.model ?? null, shown }) ?? was.model;
  const picks = new Map(state.picks).set(key, { ...was, model, daybreak: on });

  return pin({ ...state, picks }, hostId, harness);
};

const onRefresh = (state: Selection, hostId: string): Selection => {
  const wanted = changeHost(state, hostId, (was) => ({ ...was, refreshWanted: true }));
  const entry = wanted.hosts.get(hostId);

  return entry !== undefined && entry.facts.connected && wanted.current === hostId
    ? probe(wanted, hostId)
    : wanted;
};

const reduce = (state: Selection, event: SelectionEvent): Selection => {
  switch (event.type) {
    case "host":
      return onHost(state, event.host);
    case "api":
      return onApi(state);
    case "report":
      return onReport(state, event);
    case "report-failed":
      return onReportFailed(state, event);
    case "listed":
    case "listing-failed":
      return onListing(state, event);
    case "harness":
      return pin(state, event.hostId, event.harness);
    case "pick":
      return onPick(state, event);
    case "daybreak":
      return onDaybreak(state, event);
    case "refresh":
      return onRefresh(state, event.hostId);
  }
};

/** Starts a Models ask for each Harness the screen shows that this Host was never asked about. */
const askModels = (state: Selection, env: SelectionEnv): Selection => {
  const hostId = state.current;
  const entry = hostId === null ? undefined : state.hosts.get(hostId);

  if (hostId === null || entry === undefined || !entry.facts.connected) return state;

  const unknown = listedOn(state, hostId).filter(
    (kind) => !state.listings.has(keyOf(hostId, kind))
  );

  if (unknown.length === 0) return state;
  const listings = new Map(state.listings);

  unknown.forEach((harness, i) =>
    listings.set(keyOf(hostId, harness), {
      hostId,
      harness,
      status: "pending",
      models: env.cached(hostId, harness),
      request: state.seq + i + 1,
    })
  );

  return { ...state, listings, seq: state.seq + unknown.length };
};

/** The state after `event`; the same object when the event changes nothing. */
export const step = (state: Selection, event: SelectionEvent, env: SelectionEnv): Selection =>
  askModels(reduce(state, event), env);
