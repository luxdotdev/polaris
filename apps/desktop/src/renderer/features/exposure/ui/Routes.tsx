/**
 * The routes (Paper E1, E4): fixed lanes for method, route, handler, probe and a linked
 * Vulnerability's Severity, grouped DIFFERS FROM THE CODE, WITHOUT SIGNING IN, then SIGNED IN
 * folded to one row. Differing is said in words, never by a signal colour.
 */
import type { ExposureRoute, Vulnerability } from "@polaris/protocol";
import { cn, DisclosureChevron, SeverityBadge } from "@polaris/ui";
import { plural } from "../../../shell/copy.ts";
import { differsLine, probeStatus } from "../model/copy.ts";
import { type Grouped, isRead, routeKey } from "../model/routes.ts";
import { ageOf, KICKER, useNow } from "./bits.tsx";

const LANES = {
  method: "w-[52px] shrink-0",
  handler: "w-[150px] shrink-0",
  probe: "w-[104px] shrink-0",
  vulnerability: "flex w-[76px] shrink-0 justify-end",
} as const;

export interface RowsProps {
  readonly grouped: Grouped;
  readonly selected: string | null;
  /** A read route the running probe hasn't answered yet. */
  readonly queued: (route: ExposureRoute) => boolean;
  /** The Host is away: the last rows, dimmed. */
  readonly stale: boolean;
  readonly linked: (route: ExposureRoute) => Vulnerability | null;
  readonly signedInOpen: boolean;
  readonly onSelect: (key: string) => void;
  readonly onToggleSignedIn: () => void;
}

const basename = (file: string) => file.slice(file.lastIndexOf("/") + 1);

const Probe = ({ route, queued }: { readonly route: ExposureRoute; readonly queued: boolean }) => {
  const now = useNow();

  if (queued) return <span className="text-text-subtle">queued</span>;

  if (route.probe === null)
    return (
      <span
        className="text-text-subtle"
        title={isRead(route) ? undefined : "Writes are never probed"}
      >
        not probed
      </span>
    );

  return (
    <span className="text-text-subtle tabular">
      <span className="text-text-strong font-medium">{probeStatus(route.probe)}</span>
      {` · ${ageOf(route.probe.at, now)}`}
    </span>
  );
};

const Row = ({
  route,
  props,
  second,
}: {
  readonly route: ExposureRoute;
  readonly props: RowsProps;
  readonly second: boolean;
}) => {
  const key = routeKey(route);
  const v = props.linked(route);
  const selected = key === props.selected;

  return (
    <button
      type="button"
      data-testid="exposure-route"
      aria-current={selected ? "true" : undefined}
      onClick={() => props.onSelect(key)}
      className={cn(
        "rounded-row focus-visible:ring-starlight flex w-full cursor-default flex-col gap-1 px-3 py-[7px] text-left outline-none focus-visible:ring-2",
        selected ? "bg-fill-selected" : "hover:bg-fill-hover"
      )}
    >
      <span className="text-code-inline flex w-full items-baseline gap-3 font-mono">
        <span className={`${LANES.method} text-micro text-text-subtle`}>{route.method}</span>
        <span className="text-text-strong min-w-0 flex-1 truncate" title={route.path}>
          {route.path}
        </span>
        <span
          className={`${LANES.handler} text-micro text-text-subtle truncate`}
          title={`${route.handler.file}:${route.handler.line}`}
        >
          {basename(route.handler.file)}:{route.handler.line}
        </span>
        <span className={`${LANES.probe} text-caption font-sans`}>
          <Probe route={route} queued={props.queued(route)} />
        </span>
        <span className={LANES.vulnerability}>
          {v === null ? null : <SeverityBadge severity={v.severity} />}
        </span>
      </span>
      {second ? (
        <span className="text-caption text-text-default pl-[64px]">{differsLine(route)}</span>
      ) : null}
    </button>
  );
};

const Group = ({
  title,
  routes,
  props,
  second = false,
}: {
  readonly title: string;
  readonly routes: ReadonlyArray<ExposureRoute>;
  readonly props: RowsProps;
  readonly second?: boolean;
}) =>
  routes.length === 0 ? null : (
    <section aria-label={title} className="flex flex-col pb-2">
      <h3 className={`${KICKER} px-3 pt-3 pb-1.5`}>
        {title} · {routes.length}
      </h3>
      {routes.map((r) => (
        <Row key={routeKey(r)} route={r} props={props} second={second} />
      ))}
    </section>
  );

/** "32 refused a probe · 401", or how many a probe hasn't reached yet. */
const signedInNote = (routes: ReadonlyArray<ExposureRoute>) => {
  const refused = routes.filter((r) => r.probe?.outcome === "sign-in");

  const statuses = [
    ...new Set(refused.flatMap((r) => (r.probe?.status == null ? [] : [r.probe.status]))),
  ];

  const rest = routes.length - refused.length;

  const parts = [
    refused.length === 0
      ? null
      : `${refused.length} refused a probe${statuses.length === 1 ? ` · ${statuses[0]}` : ""}`,
    rest === 0 ? null : `${rest} by the code only`,
  ];

  return parts.filter((p) => p !== null).join(" · ");
};

const SignedIn = ({ props }: { readonly props: RowsProps }) => {
  const routes = props.grouped["signed-in"];
  const queued = routes.filter(props.queued).length;

  if (routes.length === 0) return null;

  return (
    <section aria-label="Signed in" className="border-hairline mt-1 flex flex-col border-t pt-1">
      <button
        type="button"
        aria-expanded={props.signedInOpen}
        data-testid="exposure-signed-in"
        onClick={props.onToggleSignedIn}
        className="rounded-row hover:bg-fill-hover focus-visible:ring-starlight flex h-8 cursor-default items-center gap-2 px-3 outline-none focus-visible:ring-2"
      >
        <DisclosureChevron open={props.signedInOpen} className="text-text-subtle" />
        <span className={`${KICKER} flex-1 text-left`}>Signed in · {routes.length}</span>
        <span className="text-caption text-text-subtle">
          {queued > 0 ? `${plural(queued, "read")} queued` : signedInNote(routes)}
        </span>
      </button>
      {props.signedInOpen
        ? routes.map((r) => <Row key={routeKey(r)} route={r} props={props} second={false} />)
        : null}
    </section>
  );
};

export const RouteRows = (props: RowsProps) => {
  const empty =
    props.grouped.differs.length + props.grouped.open.length + props.grouped["signed-in"].length ===
    0;

  return (
    <div
      data-testid="exposure-routes"
      className={cn("flex min-h-0 flex-1 flex-col", props.stale && "opacity-(--opacity-dimmed)")}
    >
      <div
        className={`${KICKER} border-hairline flex h-9 shrink-0 items-center gap-3 border-b px-6`}
      >
        <span className={LANES.method}>Method</span>
        <span className="flex-1">Route</span>
        <span className={LANES.handler}>Handler</span>
        <span className={LANES.probe}>Probe</span>
        <span className={LANES.vulnerability} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-1">
        {empty ? (
          <p className="text-caption text-text-subtle px-3 py-3">No routes match the filter.</p>
        ) : null}
        <Group title="Differs from the code" routes={props.grouped.differs} props={props} second />
        <Group title="Without signing in" routes={props.grouped.open} props={props} />
        <SignedIn props={props} />
      </div>
    </div>
  );
};
