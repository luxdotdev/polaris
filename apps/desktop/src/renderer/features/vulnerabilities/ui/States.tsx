/**
 * Vulnerabilities' Host-away and feed-error states (15-7, ADR 0145): full-panel views when
 * nothing has loaded yet, and compact banners over the last book when a live feed drops.
 */
import { Button, EmptyState, PixelAlertIcon, PlugIcon } from "@polaris/ui";
import type { AwayState } from "@polaris/view-state";
import { Match } from "effect";
import type { IpcError } from "../../../../shared/api.ts";
import { hasClientCapability } from "../../bridge.ts";

const awayHeading = (connection: AwayState, host: string) =>
  Match.value(connection).pipe(
    Match.when("offline", () => `${host} is offline`),
    Match.when("reconnecting", () => `Reconnecting to ${host}…`),
    Match.when("needs-attention", () => `${host} needs attention`),
    Match.exhaustive
  );

const awayPanelFact = (connection: AwayState, host: string, workspace: string) =>
  Match.value(connection).pipe(
    Match.when(
      "offline",
      () => `${workspace} lives on ${host}; its vulnerabilities show once its daemon answers.`
    ),
    Match.when(
      "reconnecting",
      () => `${workspace} lives on ${host}; its vulnerabilities show once its daemon answers.`
    ),
    Match.when(
      "needs-attention",
      () =>
        `Settings → Hosts says what happened; ${workspace}’s vulnerabilities show once it’s connected.`
    ),
    Match.exhaustive
  );

/** The whole panel when the Host is away before any book arrived. */
export const HostAwayPanel = ({
  connection,
  host,
  workspace,
  onReconnect,
  onHostsSettings,
}: {
  readonly connection: AwayState;
  readonly host: string;
  readonly workspace: string;
  readonly onReconnect: () => void;
  readonly onHostsSettings: () => void;
}) => (
  <div className="grid flex-1 place-items-center p-6" data-testid="vulnerabilities-host-away">
    <div className="flex flex-col items-center gap-3">
      <EmptyState
        icon={
          connection === "needs-attention" ? (
            <PixelAlertIcon size={24} className="text-text-strong" />
          ) : (
            <PlugIcon size={20} className="text-text-strong" />
          )
        }
        title={awayHeading(connection, host)}
        fact={awayPanelFact(connection, host, workspace)}
      />
      <div className="flex items-center gap-2">
        {hasClientCapability("machines") ? (
          <Button size="sm" variant="ghost" onClick={onHostsSettings}>
            Hosts settings
          </Button>
        ) : null}
        <Button size="sm" onClick={onReconnect}>
          Reconnect
        </Button>
      </div>
    </div>
  </div>
);

/** The banner over the last known book while the Host is away. */
export const HostAwayBanner = ({
  connection,
  host,
  onReconnect,
  onHostsSettings,
}: {
  readonly connection: AwayState;
  readonly host: string;
  readonly onReconnect: () => void;
  readonly onHostsSettings: () => void;
}) => (
  <div
    className="border-hairline flex shrink-0 flex-col gap-1.5 border-b px-4 py-2.5"
    data-testid="vulnerabilities-host-away"
  >
    <div className="flex items-center gap-3">
      <span className="ring-text-subtle size-1.5 shrink-0 rounded-full ring-1" />
      <span className="text-body text-text-strong font-medium">
        {awayHeading(connection, host)}
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-2">
        {hasClientCapability("machines") ? (
          <Button size="sm" variant="ghost" onClick={onHostsSettings}>
            Hosts settings
          </Button>
        ) : null}
        <Button size="sm" onClick={onReconnect}>
          Reconnect
        </Button>
      </span>
    </div>
    <p className="text-caption text-text-default">
      Showing what was last read from {host}. Dismiss, reopen and new sweeps are unavailable until
      it’s back.
    </p>
  </div>
);

/** The banner over the last known book when the live watch fails while connected. */
export const FeedErrorBanner = ({
  error,
  onRetry,
}: {
  readonly error: IpcError;
  readonly onRetry: () => void;
}) => (
  <div
    role="alert"
    className="border-hairline flex shrink-0 items-center gap-3 border-b px-4 py-2.5"
    data-testid="vulnerabilities-feed-error"
  >
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="text-body text-failed-text font-medium">{error.message}</span>
      {error.fix === undefined ? null : (
        <span className="text-caption text-text-subtle">{error.fix}</span>
      )}
    </div>
    <Button size="sm" onClick={onRetry}>
      Retry
    </Button>
  </div>
);
