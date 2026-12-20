/**
 * The states (Paper E3): no Services in a framework the Daemon recognises, a Service with no
 * routes, and the Host offline with the last routes as of their scan.
 */
import type { ExposureService } from "@polaris/protocol";
import { Button, EmptyState, Kbd, PixelAlertIcon, PlugIcon } from "@polaris/ui";
import type { AwayState } from "@polaris/view-state";
import { Match } from "effect";
import { commandShortcut } from "../../../../shared/keymap.ts";
import { FRAMEWORKS, RECOGNISED } from "../model/copy.ts";
import { ageOf, Kicker, LINK, useNow } from "./bits.tsx";
import { hasClientCapability } from "../../bridge.ts";

export const NoServices = ({ workspace }: { readonly workspace: string }) => (
  <div className="grid flex-1 place-items-center p-6" data-testid="exposure-no-services">
    <div className="ring-hairline rounded-panel flex max-w-[440px] flex-col gap-4 p-5 ring-1 ring-inset">
      <h2 className="text-body text-text-strong font-medium">No services found in {workspace}</h2>
      <p className="text-caption text-text-default">
        No recognised web framework was found in this checkout.
      </p>
      <div className="bg-well rounded-row flex flex-col gap-2 px-3 py-2.5">
        <Kicker>Recognised frameworks</Kicker>
        <p className="text-code-inline text-text-default font-mono">
          {RECOGNISED.map((f) => FRAMEWORKS[f]).join(" · ")}
        </p>
        <p className="text-caption text-text-subtle">
          A Dockerfile that exposes a port is a service too, with no routes until it uses one.
        </p>
      </div>
      <p className="text-caption text-text-subtle">The map refreshes when the code changes.</p>
    </div>
  </div>
);

export const NoRoutes = ({
  service,
  onOpenFolder,
}: {
  readonly service: ExposureService;
  readonly onOpenFolder: () => void;
}) => (
  <div className="grid flex-1 place-items-center p-6" data-testid="exposure-no-routes">
    <div className="flex max-w-[420px] flex-col gap-3">
      <h2 className="text-body text-text-strong font-medium">
        {service.name} <span className="text-text-subtle font-mono font-normal">{service.id}</span>
      </h2>
      <p className="text-caption text-text-default">
        {service.kind === "worker"
          ? "No HTTP routes. It serves no requests, so nothing in it is reachable from outside. If it starts listening, its routes show up here."
          : "No routes found in its code, so nothing in it is reachable from outside as far as Polaris can tell."}
      </p>
      {hasClientCapability("editor") ? (
        <button type="button" className={`${LINK} self-start`} onClick={onOpenFolder}>
          Open {service.id} in Edit
          <Kbd variant="plain">{commandShortcut("view.edit")}</Kbd>
        </button>
      ) : null}
    </div>
  </div>
);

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
      () => `${workspace} lives on ${host}; its routes show once its daemon answers.`
    ),
    Match.when(
      "reconnecting",
      () => `${workspace} lives on ${host}; its routes show once its daemon answers.`
    ),
    Match.when(
      "needs-attention",
      () => `Settings → Hosts says what happened; ${workspace}’s routes show once it’s connected.`
    ),
    Match.exhaustive
  );

/** The banner over the last routes while the Host is away. */
export const HostAway = ({
  connection,
  host,
  scannedAt,
  workspace,
  onReconnect,
  onHostsSettings,
}: {
  readonly connection: AwayState;
  readonly host: string;
  readonly scannedAt: number | null;
  readonly workspace: string;
  readonly onReconnect: () => void;
  readonly onHostsSettings: () => void;
}) => {
  const now = useNow();

  return (
    <div
      className="border-hairline flex shrink-0 flex-col gap-2 border-b px-6 py-3"
      data-testid="exposure-host-away"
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
        {workspace} lives on {host}, so its routes and probes come from there.
        {scannedAt === null ? "" : ` This is what it found ${ageOf(scannedAt, now)} ago;`} nothing
        can be probed until it is back.
      </p>
    </div>
  );
};

/** The whole panel when the Host is away before any snapshot arrived. */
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
  <div className="grid flex-1 place-items-center p-6" data-testid="exposure-host-away-empty">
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
