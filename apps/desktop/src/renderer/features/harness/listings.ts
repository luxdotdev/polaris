/**
 * Each Harness's Models on each Host (`harness.models`): asked once per Host and Harness until
 * someone refreshes, and kept in one store, so every picker, gate and send reads the same answer.
 */
import type { HarnessKind } from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import { polaris } from "../bridge.ts";
import type { ModelData } from "./model/models.ts";
import { type AccessData, type Listing, UNKNOWN_ACCESS } from "./model/security.ts";

export interface ModelsState {
  readonly models: ReadonlyArray<ModelData>;
  /** The Harness can change an Agent Session's Model between Turns (`SetModel`). */
  readonly switchesModel: boolean;
  /** The Harness can move a running command into the background (`BackgroundCommand`). */
  readonly backgroundsCommands: boolean;
  /** The Harness can stop one Subagent while its Turn goes on (`StopSubagent`). */
  readonly stopsSubagents?: boolean;
  /** The Harness takes the user's shell commands (`RunShellCommand`); false from older Daemons. */
  readonly runsShellCommands: boolean;
  /** The Harness takes attachments in a steer (`Steer.attachments`); false from older Daemons. */
  readonly steersAttachments: boolean;
  /** The account's gated access (Daybreak, CVP); unknown until the Harness answers. */
  readonly access: AccessData;
  /** Nothing was ever listed and the last ask failed. */
  readonly error: string | null;
  /** The newest ask failed, but an earlier answer was kept: its Models and abilities stand. */
  readonly refreshError: string | null;
  readonly loading: boolean;
}

export const NO_MODELS: ModelsState = {
  models: [],
  switchesModel: false,
  backgroundsCommands: false,
  stopsSubagents: false,
  runsShellCommands: false,
  steersAttachments: false,
  access: UNKNOWN_ACCESS,
  error: null,
  refreshError: null,
  loading: true,
};

/** A listing nobody asked for (off, or read from an empty cache): nothing, and not loading. */
export const NOT_ASKED: ModelsState = { ...NO_MODELS, loading: false };

export const listingKey = (hostKey: string, harness: HarnessKind) => `${hostKey}\u0000${harness}`;

/** One Host and Harness's listing: its last good answer, the last failure, and whether it's asked. */
export interface ListingEntry {
  /** The last good answer; a failed refresh keeps it. */
  readonly last: ModelsState | null;
  /** The newest answer's failure; cleared by a good one. */
  readonly error: string | null;
  /** A request is out (the first ask, an ask again after a failure, or a refresh). */
  readonly asking: boolean;
}

/** Each listing per Host and Harness; a refresh replaces its answer for everyone reading it. */
export const listings = createStore<Readonly<Record<string, ListingEntry>>>(() => ({}));

/** Every reader's one view of an entry: the last good answer, with a newer failure beside it. */
export const modelsStateOf = (entry: ListingEntry | undefined): ModelsState => {
  if (entry === undefined) return NO_MODELS;
  const { last, error } = entry;

  if (last !== null) return { ...last, error: null, refreshError: error, loading: false };

  return error === null ? NO_MODELS : { ...NO_MODELS, error, loading: false };
};

const setEntry = (key: string, patch: (entry: ListingEntry) => ListingEntry) =>
  listings.setState((s) => ({
    [key]: patch(s[key] ?? { last: null, error: null, asking: false }),
  }));

/** The latest request per Host and Harness, answered or not. */
const requests = new Map<string, Promise<ModelsState>>();

/** What each listing answered, for code that can't wait on it (a shortcut's `enabled`). */
const answered = new Map<string, ModelsState>();

/** Whether the Harness on this Host said it can move a running command into the background. */
export const harnessBackgroundsCommands = (hostKey: string, harness: HarnessKind): boolean =>
  answered.get(listingKey(hostKey, harness))?.backgroundsCommands === true;

/** The Models, from the latest request unless `refresh` asks the Harness again. */
export const fetchModels = (hostKey: string, harness: HarnessKind, refresh: boolean) => {
  const key = listingKey(hostKey, harness);
  const latest = requests.get(key);

  if (latest !== undefined && !refresh) return latest;

  const request = polaris()
    .request("harness.models", { hostKey, harness, refresh })
    .then((result): ModelsState =>
      result.ok
        ? { ...result.value, error: null, refreshError: null, loading: false }
        : { ...NO_MODELS, error: result.error.message, loading: false }
    );

  void request.then((state) => {
    // An older request answering after a refresh doesn't overwrite the newer answer.
    if (requests.get(key) !== request) return;
    setEntry(key, (entry) =>
      state.error === null
        ? { last: state, error: null, asking: false }
        : { last: entry.last, error: state.error, asking: false }
    );

    // A failure is asked again the next time a picker opens or a Model is sent.
    if (state.error === null) answered.set(key, state);
    else requests.delete(key);
  });
  requests.set(key, request);
  setEntry(key, (entry) => ({ ...entry, asking: true }));

  return request;
};

/** The listing as the access gate reads it (`model/security.ts`). */
export const listingOf = (state: ModelsState): Listing => ({
  models: state.models,
  access: state.access,
  state: state.loading ? "loading" : state.error === null ? "answered" : "failed",
});

/**
 * The newest listing, waiting for it when none has answered yet or a refresh is under way. A
 * refresh started during the wait supersedes what was awaited, so it waits again for that one.
 */
export const currentListing = async (hostKey: string, harness: HarnessKind): Promise<Listing> => {
  const key = listingKey(hostKey, harness);

  for (;;) {
    const request = fetchModels(hostKey, harness, false);
    await request;
    const newest = requests.get(key);

    // A failed newest request is dropped, so there's nothing newer to wait for.
    if (newest === request || newest === undefined)
      return listingOf(modelsStateOf(listings.getState()[key]));
  }
};

/** For tests: forgets every listing, request and answer. */
export const resetListings = () => {
  requests.clear();
  answered.clear();
  listings.setState(() => ({}), true);
};
