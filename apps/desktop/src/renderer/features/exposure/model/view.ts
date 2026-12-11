/**
 * Exposure's workbench view (06-7, ADR 0145): resolves the snapshot feed's `ResourceView`, the
 * chosen environment and the selected Service into one tagged value rendered by one `Match`.
 */
import type { ExposureService, ExposureSnapshot } from "@polaris/protocol";
import { type AwayState, ResourceView } from "@polaris/view-state";
import { Data, Option } from "effect";
import type { IpcError } from "../../../../shared/api.ts";

/** A snapshot tagged with the Requests environment it was scanned in. */
export interface TaggedSnapshot {
  readonly value: ExposureSnapshot;
  readonly environment: string | null;
}

export type ExposureResource = ResourceView<TaggedSnapshot, IpcError>;

export interface SidebarSnapshot {
  readonly snapshot: ExposureSnapshot | null;
  readonly selected: ExposureService | null;
  readonly current: boolean;
}

export type ExposureWorkbenchView = Data.TaggedEnum<{
  Loading: Record<never, never>;
  AwayEmpty: { readonly connection: AwayState };
  Failed: {
    readonly error: IpcError;
    readonly sidebar: SidebarSnapshot;
    /** Retrying reopens the watch; it can't help a daemon that doesn't support Exposure. */
    readonly canRetry: boolean;
    /** A Requests environment is chosen, so the user can go back to none. */
    readonly canClearEnvironment: boolean;
  };
  NoServices: { readonly away: Option.Option<AwayState>; readonly scannedAt: number | null };
  NoRoutes: {
    readonly snapshot: ExposureSnapshot;
    readonly service: ExposureService;
    readonly current: boolean;
    readonly away: Option.Option<AwayState>;
  };
  Routes: {
    readonly snapshot: ExposureSnapshot;
    readonly service: ExposureService;
    readonly current: boolean;
    readonly away: Option.Option<AwayState>;
    readonly canProbe: boolean;
  };
}>;

export const ExposureWorkbenchView = Data.taggedEnum<ExposureWorkbenchView>();

export interface ExposureViewInput {
  readonly resource: ExposureResource;
  readonly environment: string | null;
  readonly selectedServiceId: string | null;
}

const pickService = (snapshot: ExposureSnapshot, selectedServiceId: string | null) =>
  snapshot.services.find((s) => s.id === selectedServiceId) ?? snapshot.services[0];

const fromSnapshot = (
  tagged: TaggedSnapshot,
  environment: string | null,
  selectedServiceId: string | null,
  away: Option.Option<AwayState>
): ExposureWorkbenchView => {
  const snapshot = tagged.value;
  const service = pickService(snapshot, selectedServiceId);

  if (service === undefined)
    return ExposureWorkbenchView.NoServices({ away, scannedAt: snapshot.scannedAt });

  const current = tagged.environment === environment;

  if (service.routes.length === 0)
    return ExposureWorkbenchView.NoRoutes({ snapshot, service, current, away });

  return ExposureWorkbenchView.Routes({
    snapshot,
    service,
    current,
    away,
    canProbe: Option.isNone(away) && current && service.origin !== null,
  });
};

const sidebarFromLast = (
  last: Option.Option<TaggedSnapshot>,
  environment: string | null,
  selectedServiceId: string | null
): SidebarSnapshot => {
  if (Option.isNone(last)) return { snapshot: null, selected: null, current: false };
  const snapshot = last.value.value;

  return {
    snapshot,
    selected: pickService(snapshot, selectedServiceId) ?? null,
    current: last.value.environment === environment,
  };
};

export const exposureViewOf = ({
  resource,
  environment,
  selectedServiceId,
}: ExposureViewInput): ExposureWorkbenchView =>
  ResourceView.$match(resource, {
    Loading: () => ExposureWorkbenchView.Loading(),
    Empty: () => ExposureWorkbenchView.NoServices({ away: Option.none(), scannedAt: null }),
    Failed: ({ error, last }) =>
      ExposureWorkbenchView.Failed({
        error,
        sidebar: sidebarFromLast(last, environment, selectedServiceId),
        canRetry: error.code !== "Unsupported",
        canClearEnvironment: environment !== null,
      }),
    Away: ({ connection, last }) =>
      Option.isNone(last)
        ? ExposureWorkbenchView.AwayEmpty({ connection })
        : fromSnapshot(last.value, environment, selectedServiceId, Option.some(connection)),
    Ready: ({ value }) => fromSnapshot(value, environment, selectedServiceId, Option.none()),
  });

/** What the sidebar displays for the current workbench view. */
export const sidebarOf = (view: ExposureWorkbenchView): SidebarSnapshot =>
  ExposureWorkbenchView.$match(view, {
    Loading: () => ({ snapshot: null, selected: null, current: false }),
    AwayEmpty: () => ({ snapshot: null, selected: null, current: false }),
    Failed: ({ sidebar }) => sidebar,
    NoServices: () => ({ snapshot: null, selected: null, current: false }),
    NoRoutes: ({ snapshot, service, current }) => ({ snapshot, selected: service, current }),
    Routes: ({ snapshot, service, current }) => ({ snapshot, selected: service, current }),
  });

/** Fact copy for a failed watch: the error's own fix, else a sentence; never a raw code. */
export const exposureErrorFact = (error: IpcError) =>
  error.fix ??
  (error.code === "Unsupported"
    ? "Update the daemon in Settings → Hosts to map this checkout"
    : "Polaris couldn’t map this checkout’s services. Retry to map them again.");
