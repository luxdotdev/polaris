/**
 * Each Agent Session's Exposure view, kept while the user moves around: the Service and route
 * open, the filter, the environment probes go through, and the probes running now.
 */
import type { SessionId, WorkspaceId } from "@polaris/protocol";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

/** The checkout Exposure maps: an Agent Session's, in its Workspace on a Host. */
export interface ExposureAt {
  readonly hostKey: string;
  readonly workspaceId: WorkspaceId;
  readonly sessionId: SessionId;
}

export const atKey = (at: ExposureAt) => `${at.hostKey}\u0000${at.sessionId}`;

export interface ExposureView {
  /** A Service id (its folder); null shows the first. */
  readonly service: string | null;
  /** A `routeKey`; null shows the first route of the Service. */
  readonly route: string | null;
  readonly filter: string;
  /** The Requests environment that sets origins; null infers `http://localhost:<port>`. */
  readonly environment: string | null;
  readonly signedInOpen: boolean;
  /** Service ids with a probe in flight. */
  readonly probing: ReadonlyArray<string>;
  /** The last probe's refusal, by Service id. */
  readonly probeError: Readonly<Record<string, string>>;
}

export const EMPTY_VIEW: ExposureView = {
  service: null,
  route: null,
  filter: "",
  environment: null,
  signedInOpen: false,
  probing: [],
  probeError: {},
};

const store = createStore<Readonly<Record<string, ExposureView>>>(() => ({}));

export const readView = (at: ExposureAt) => store.getState()[atKey(at)] ?? EMPTY_VIEW;

export const updateView = (at: ExposureAt, change: Partial<ExposureView>) =>
  store.setState((s) => ({ ...s, [atKey(at)]: { ...readView(at), ...change } }));

export const useExposureView = (at: ExposureAt) =>
  useStore(store, (s) => s[atKey(at)] ?? EMPTY_VIEW);

/** Tests and previews start each scene from nothing. */
export const resetViews = () => store.setState({}, true);
