/**
 * The host page's Polaris Relay route (Paper HS-D; D2, D2b; ENG-461, ENG-948): off until
 * the user turns it on, with Polaris Cloud's relay or their own. Linked devices reach the host through it.
 */
import { POLARIS_CLOUD_RELAY_URL } from "@polaris/protocol";
import { Input, SettingsButton, Switch } from "@polaris/ui";
import { Match } from "effect";
import { useEffect, useSyncExternalStore } from "react";
import type { RelayRouteView } from "../../../shared/linkedDevicesContract.ts";
import { polaris } from "../bridge.ts";
import { call } from "./hooks.tsx";
import { type Flow, FlowLine } from "./page/FlowLine.tsx";
import { isOwnRelay, type RelayRow, relayRowOf, relayRoutes } from "./relayMachine.ts";

export { isOwnRelay } from "./relayMachine.ts";

const devices = (n: number) => `${n} device${n === 1 ? "" : "s"}`;

/** The relay the route uses when on, or would use when turned on; "" while your own is unset. */
export const relayAddress = (route: RelayRouteView | null, own: boolean, draft: string): string => {
  if (route?.state === "on") return route.url ?? "";

  return own ? draft.trim() : POLARIS_CLOUD_RELAY_URL;
};

const CLOUD = "Polaris Cloud";

const SHOWN: RelayRow = { kind: "shown", busy: false, stalled: false };

/** The line under the name: which relay, whether it's connected, or what turning it on needs. */
export const relayStatusLine = (
  route: RelayRouteView | null,
  own: boolean,
  draft: string,
  linked: number,
  row: RelayRow = route === null ? { kind: "checking" } : SHOWN
): string => {
  if (row.kind === "failed") return `Couldn't check · ${row.message}`;

  if (route === null) return "Checking…";

  if (route.state === "on") {
    const waiting = row.kind === "shown" && row.stalled ? "Not connected" : "Connecting…";
    const state = route.connected ? `Connected · ${devices(linked)}` : waiting;

    return isOwnRelay(route.url) ? state : `${state} · ${CLOUD}`;
  }

  if (!own) return `Off · ${CLOUD}`;

  return draft.trim() === "" ? "Add a relay to turn it on" : "Off";
};

export interface RelayRouteRowProps {
  readonly hostLabel: string;
  readonly route: RelayRouteView | null;
  readonly linked: number;
  /** The user's own relay is chosen instead of Polaris Cloud's. */
  readonly own: boolean;
  readonly draft: string;
  readonly busy: boolean;
  /** How the row reads (`relayRowOf`); omitted, it follows `route` alone. */
  readonly row?: RelayRow;
  readonly onOwn: (own: boolean) => void;
  readonly onDraft: (url: string) => void;
  readonly onChange: (on: boolean) => void;
  /** Retry a failed read, or Check again once connecting stopped asking. */
  readonly onRetry?: () => void;
}

/** A route that stopped asking draws as off: "Not connected" doesn't animate. */
const flowOf = (route: RelayRouteView | null, row: RelayRow): Flow => {
  if (route?.state !== "on") return "off";

  if (route.connected) return "live";

  return row.kind === "shown" && row.stalled ? "off" : "connecting";
};

/** While off: Polaris Cloud's relay with a way to your own, or your own's URL with a way back. */
const RelayChoice = ({
  own,
  draft,
  busy,
  onOwn,
  onDraft,
}: Pick<RelayRouteRowProps, "own" | "draft" | "busy" | "onOwn" | "onDraft">) => (
  <div className="flex flex-col items-start gap-1.5">
    {own ? (
      <Input
        aria-label="Relay URL"
        className="text-code-inline font-mono"
        value={draft}
        placeholder="wss://relay.example.com/v1"
        disabled={busy}
        onChange={(event) => onDraft(event.target.value)}
      />
    ) : null}
    <SettingsButton
      variant="ghost"
      className="h-6 px-2"
      disabled={busy}
      onClick={() => onOwn(!own)}
    >
      {own ? "Use Polaris Cloud" : "Use your own relay"}
    </SettingsButton>
  </div>
);

/** Paper HS-D's row: the flow line, "Polaris Relay" over its mono state, and the switch. */
export const RelayRouteRow = ({
  hostLabel,
  route,
  linked,
  own,
  draft,
  busy,
  row = route === null ? { kind: "checking" } : SHOWN,
  onOwn,
  onDraft,
  onChange,
  onRetry,
}: RelayRouteRowProps) => {
  const on = route?.state === "on";
  const line = relayStatusLine(route, own, draft, linked, row);

  const retry = Match.value(row).pipe(
    Match.when({ kind: "failed" }, () => "Retry"),
    Match.when({ kind: "shown", stalled: true }, () => "Check again"),
    Match.orElse(() => null)
  );

  return (
    <div className="flex flex-col gap-2.5 px-4 py-3.5" data-testid="relay-route">
      <div className="flex items-center gap-2.5">
        <FlowLine flow={flowOf(route, row)} via="relay" />
        <div
          className="flex min-w-0 flex-1 flex-col"
          title={`Your phone reaches ${hostLabel} from anywhere. The relay passes encrypted traffic it can't read.`}
        >
          <span className="text-body text-text-default">Polaris Relay</span>
          <span
            className="text-text-subtle truncate font-mono text-[10px] leading-[14px] uppercase"
            title={line}
          >
            {line}
          </span>
        </div>
        <Switch
          aria-label="Polaris Relay"
          checked={on}
          disabled={busy || route === null || (!on && own && draft.trim() === "")}
          onCheckedChange={onChange}
        />
      </div>
      {retry === null || onRetry === undefined ? null : (
        <div className="flex pl-[130px]">
          <SettingsButton variant="ghost" className="h-6 px-2" onClick={onRetry}>
            {retry}
          </SettingsButton>
        </div>
      )}
      {on || route === null ? null : (
        <RelayChoice own={own} draft={draft} busy={busy} onOwn={onOwn} onDraft={onDraft} />
      )}
    </div>
  );
};

/** How often a route that's on but not yet connected is read again. */
const connectingPollMs = 2_000;

/** Reads the route and the linked devices for the attempt the machine just took. */
const readRoute = (hostKey: string, withDevices: boolean) => {
  const { attempt } = relayRoutes.get(hostKey).context;

  void Promise.all([
    polaris().request("relayRoute.status", { hostKey }),
    withDevices ? polaris().request("devices.list", { hostKey }) : Promise.resolve(null),
  ]).then(([status, list]) =>
    relayRoutes.send(
      hostKey,
      status.ok
        ? {
            type: "answered",
            attempt,
            route: status.value,
            linked:
              list?.ok === true ? list.value.filter((d) => d.unlinkedAt === null).length : null,
          }
        : { type: "failed", attempt, message: status.error.message }
    )
  );
};

/** Turns the route on or off, or stores Polaris Cloud; a refusal toasts (through `call`). */
const changeRoute = (hostKey: string, work: () => Promise<RelayRouteView | null>) => {
  const { attempt } = relayRoutes.get(hostKey).context;

  void work().then((route) =>
    relayRoutes.send(
      hostKey,
      route === null ? { type: "refused", attempt } : { type: "changed", attempt, route }
    )
  );
};

/**
 * Read when shown, with Retry when the host refuses; turning it on sends the URL in the field,
 * and a refusal toasts. With `canSetUrl` (`linked-devices.relay-url`), going back to Polaris
 * Cloud while off is stored.
 */
export const useRelayRoute = (hostKey: string, pollMs = connectingPollMs, canSetUrl = false) => {
  const snapshot = useSyncExternalStore(relayRoutes.subscribe, () => relayRoutes.get(hostKey));
  const { route, linked, own, draft, polls } = snapshot.context;
  const row = relayRowOf(snapshot);

  useEffect(() => {
    if (relayRoutes.send(hostKey, { type: "read" })) readRoute(hostKey, true);

    return () => void relayRoutes.send(hostKey, { type: "leave" });
  }, [hostKey]);

  const connecting = snapshot.value === "shown" && route?.state === "on" && !route.connected;

  // The Daemon dials the relay after it answers, so "Connecting…" is read again until it connects.
  useEffect(() => {
    if (!connecting) return undefined;

    const timer = setTimeout(() => {
      if (relayRoutes.send(hostKey, { type: "poll" })) readRoute(hostKey, false);
    }, pollMs);

    return () => clearTimeout(timer);
  }, [connecting, polls, hostKey, pollMs]);

  const onChange = (on: boolean) => {
    if (!relayRoutes.send(hostKey, { type: "change" })) return;
    changeRoute(hostKey, () =>
      on
        ? call("relayRoute.enable", { hostKey, url: own ? draft.trim() : POLARIS_CLOUD_RELAY_URL })
        : call("relayRoute.disable", { hostKey })
    );
  };

  const onOwn = (next: boolean) => {
    const stored = !next && canSetUrl && route?.state === "off" && isOwnRelay(route.url);

    if (!stored) return void relayRoutes.send(hostKey, { type: "own", own: next });

    if (relayRoutes.send(hostKey, { type: "useCloud" }))
      changeRoute(hostKey, () => call("relayRoute.setUrl", { hostKey, url: null }));
  };

  const onRetry = () => {
    if (relayRoutes.send(hostKey, { type: "read" })) readRoute(hostKey, row.kind === "failed");
  };

  return {
    route,
    linked,
    own,
    draft,
    busy: row.kind === "shown" && row.busy,
    row,
    onOwn,
    onDraft: (url: string) => void relayRoutes.send(hostKey, { type: "draft", draft: url }),
    onChange,
    onRetry,
  };
};

export const RelayRoute = ({
  hostKey,
  hostLabel,
  pollMs,
  canSetUrl,
}: {
  readonly hostKey: string;
  readonly hostLabel: string;
  readonly pollMs?: number;
  readonly canSetUrl?: boolean;
}) => <RelayRouteRow hostLabel={hostLabel} {...useRelayRoute(hostKey, pollMs, canSetUrl)} />;
