/**
 * Exposure's boundary: the `exposure.*` calls this view makes over IPC
 * (shared/exposureContract.ts), and Requests' environment names. Fixtures swap in only in
 * previews and tests.
 */
import type { ExposureService, ExposureSnapshot } from "@polaris/protocol";
import type { IpcError, Result } from "../../../../shared/api.ts";
import { polaris } from "../../bridge.ts";
import type { ExposureAt } from "../model/store.ts";

export interface Watch<A> {
  readonly next: (item: A) => void;
  readonly end?: (error: IpcError | null) => void;
}

export interface ExposureApi {
  /** The checkout's Services in `environment`, again on every change; returns a stop function. */
  readonly watch: (
    at: ExposureAt,
    environment: string | null,
    on: Watch<ExposureSnapshot>
  ) => () => void;
  /** The user's own probe of one Service's read routes: never held for an Origin Approval. */
  readonly probe: (
    at: ExposureAt,
    service: string,
    environment: string | null
  ) => Promise<Result<ExposureService>>;
  /** The checkout's Requests environments (`http-client.env.json`), by name. */
  readonly environments: (at: ExposureAt, on: Watch<ReadonlyArray<string>>) => () => void;
}

const session = (at: ExposureAt) => ({ hostKey: at.hostKey, sessionId: at.sessionId });

const inEnvironment = (environment: string | null) => (environment === null ? {} : { environment });

export const liveExposureApi: ExposureApi = {
  watch: (at, environment, on) =>
    polaris().subscribe(
      "exposure.watch",
      { ...session(at), ...inEnvironment(environment) },
      {
        items: (items) => {
          const last = items.at(-1);

          if (last !== undefined) on.next(last);
        },
        end: (error) => on.end?.(error),
      }
    ),
  probe: (at, service, environment) =>
    polaris().request("exposure.probe", {
      ...session(at),
      service,
      ...inEnvironment(environment),
    }),
  environments: (at, on) =>
    polaris().subscribe("requests.watch", session(at), {
      items: (items) => {
        const last = items.at(-1);

        if (last !== undefined) on.next(last.environments);
      },
      end: (error) => on.end?.(error),
    }),
};
