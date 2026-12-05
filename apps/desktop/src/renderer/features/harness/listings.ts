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
  readonly error: string | null;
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
  loading: true,
};

export const listingKey = (hostKey: string, harness: HarnessKind) => `${hostKey}\u0000${harness}`;

/** The latest answer per Host and Harness; a refresh replaces it for everyone reading it. */
export const listings = createStore<Readonly<Record<string, ModelsState>>>(() => ({}));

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
        ? { ...result.value, error: null, loading: false }
        : { ...NO_MODELS, error: result.error.message, loading: false }
    );

  void request.then((state) => {
    // An older request answering after a refresh doesn't overwrite the newer answer.
    if (requests.get(key) !== request) return;
    listings.setState({ [key]: state });

    // A failure is asked again the next time a picker opens or a Model is sent.
    if (state.error === null) answered.set(key, state);
    else requests.delete(key);
  });
  requests.set(key, request);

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
    const state = await request;
    const newest = requests.get(key);

    // A failed newest request is dropped, so there's nothing newer to wait for.
    if (newest === request || newest === undefined) return listingOf(state);
  }
};
