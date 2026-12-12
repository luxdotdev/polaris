/**
 * The connection bar above the tabs (DESIGN.md, Data → Connection bar; Paper D1/D3): the label
 * kicker, engine and version, host:port, database and table in mono, then the agents' access.
 * A coloured label tints the bar (rule/data-source-label); clicking opens its instrument card.
 */
import type { DataSource } from "@polaris/protocol";
import { cn, Popover, PopoverTrigger } from "@polaris/ui";
import { Data } from "effect";
import { useEffect } from "react";
import { useApp } from "../../../shell/hooks.ts";
import type { IpcError } from "../../../../shared/api.ts";
import {
  SourceLookup,
  sourceLookupOf,
  type SourcesView,
  sourcesIn,
  useDataSourcesView,
} from "../data/hooks.tsx";
import { refreshSources } from "../model/refresh.ts";
import { accessShort, accessText, barParts, kickerText, LABEL_TONES } from "../model/source.ts";
import type { DataTab } from "../model/tabs.ts";
import { useSqlSource } from "../sql/state.ts";
import { setConnectionCard, useConnectionCard } from "./connection/cardStore.ts";
import { ConnectionCard } from "./connection/ConnectionCard.tsx";
import type { DataSlotProps } from "./slots.ts";

const BAR =
  "h-row mx-gap mt-gap rounded-row gap-row-x @container flex shrink-0 items-center px-3 text-left ring-1 ring-inset";

export type BarView = Data.TaggedEnum<{
  /** No list read yet, or nothing to show. */
  Hidden: Record<never, never>;
  /** The list couldn't be read and none was before. */
  Failed: { readonly error: IpcError };
  Shown: { readonly source: DataSource };
  /** The tab's source isn't in the list (a SQL tab with none chosen too). */
  Gone: { readonly name: string; readonly kind: DataTab["kind"] };
}>;

export const BarView = Data.taggedEnum<BarView>();

/**
 * Where a query would go: the active tab's source (a SQL tab's chosen one), else the first. A tab
 * whose source isn't listed is `Gone`, never shown as another source.
 */
export const barOf = (
  view: SourcesView,
  active: DataTab | null,
  sqlSource: string | null
): BarView => {
  const list = sourcesIn(view);
  const name = active === null ? (list?.[0]?.name ?? "") : (sqlSource ?? active.sourceId);

  // Gone only against a list read: before one, nothing is known to be missing.
  const gone = () =>
    active === null || list === null ? BarView.Hidden() : BarView.Gone({ name, kind: active.kind });

  return SourceLookup.$match(sourceLookupOf(view, name), {
    Looking: () => BarView.Hidden(),
    Away: () => BarView.Hidden(),
    Unlisted: ({ error }) => BarView.Failed({ error }),
    Unchosen: gone,
    Listed: ({ source }) => BarView.Shown({ source }),
    Gone: gone,
  });
};

/** Access words in text-subtle whatever the label (rule/data-source-label), short when narrow. */
const Access = ({ source }: { readonly source: DataSource }) => {
  if (source.reachable === false)
    return (
      <span className="text-caption text-failed-text shrink-0" data-testid="data-connection-access">
        Can't reach it
      </span>
    );
  const needsYou = source.access === "needs-approval";
  const tone = needsYou ? "text-text-default" : "text-text-subtle";

  return (
    <span
      className={cn("text-caption shrink-0 whitespace-nowrap", tone)}
      title={accessText(source)}
    >
      <span className="hidden @min-[640px]:inline" data-testid="data-connection-access">
        {accessText(source)}
      </span>
      <span className="@min-[640px]:hidden" data-testid="data-connection-access-short">
        {accessShort(source)}
      </span>
    </span>
  );
};

const Divider = ({ red }: { readonly red: boolean }) => (
  <span className={cn("h-3.5 w-px shrink-0", red ? "bg-severity-critical/40" : "bg-hairline")} />
);

/** The checkout's list couldn't be read: say so where the source would be. */
const FailedBar = ({ error }: { readonly error: IpcError }) => (
  <div
    data-testid="data-connection-bar"
    data-failed=""
    role="alert"
    className={cn(BAR, "bg-well ring-hairline")}
  >
    <span className="text-caption text-failed-text shrink-0">Couldn't load data sources</span>
    <Divider red={false} />
    <span className="text-caption text-text-subtle min-w-0 flex-1 truncate" title={error.message}>
      {error.message}
    </span>
  </div>
);

/** The tab's source isn't in the checkout's list: say so, with no label colour. */
const GoneBar = ({ name, kind }: { readonly name: string; readonly kind: DataTab["kind"] }) => (
  <div data-testid="data-connection-bar" data-gone="" className={cn(BAR, "bg-well ring-hairline")}>
    <span
      className="text-micro text-text-subtle shrink-0 font-mono font-medium tracking-[0.06em]"
      data-testid="data-connection-kicker"
    >
      NOT IN THIS CHECKOUT
    </span>
    <Divider red={false} />
    <span className="text-caption text-text-default min-w-0 flex-1 truncate font-mono" dir="auto">
      {name}
    </span>
    <span className="text-caption text-text-subtle shrink-0" data-testid="data-connection-access">
      {kind === "sql" ? "Choose a data source in the run bar" : "Its data source is gone"}
    </span>
  </div>
);

export const ConnectionBar = (props: DataSlotProps) => {
  const { view } = useDataSourcesView(props.at);
  const sqlSource = useSqlSource(props.at, props.active);

  return BarView.$match(barOf(view, props.active, sqlSource), {
    Hidden: () => null,
    Failed: ({ error }) => <FailedBar error={error} />,
    Gone: ({ name, kind }) => <GoneBar name={name} kind={kind} />,
    Shown: ({ source }) => <SourceBar {...props} source={source} />,
  });
};

const SourceBar = ({
  at,
  hostKey,
  active,
  source,
}: DataSlotProps & { readonly source: DataSource }) => {
  const open = useConnectionCard();
  const { hostKey: atHost, sessionId } = at;

  // Opening the card re-lists, so an approval in it targets what the checkout holds now.
  useEffect(() => {
    if (open) refreshSources({ hostKey: atHost, sessionId });
  }, [open, atHost, sessionId]);

  useEffect(() => () => setConnectionCard(false), []);

  const connected = useApp(
    (s) => s.hosts.find((h) => h.key === hostKey)?.status.state === "connected"
  );

  const colour = source.label.colour;
  const tone = LABEL_TONES[colour];
  const table = active?.kind === "table" && active.sourceId === source.name ? active.table : null;
  const kicker = kickerText(source);

  return (
    <Popover open={open} onOpenChange={setConnectionCard}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="data-connection-bar"
          data-colour={colour}
          aria-label={`${source.name} connection`}
          className={cn(
            BAR,
            "focus-visible:ring-starlight cursor-default outline-none focus-visible:ring-2",
            tone.ground,
            !connected && "opacity-(--opacity-dimmed)"
          )}
        >
          <span
            className={cn(
              "text-micro max-w-[24ch] shrink-0 truncate font-mono font-medium tracking-[0.06em]",
              colour === "none" ? "text-text-subtle" : tone.text
            )}
            title={kicker}
            dir="auto"
            data-testid="data-connection-kicker"
          >
            {kicker}
          </span>
          <Divider red={colour === "red"} />
          <span
            className={cn(
              "text-caption min-w-0 flex-1 truncate font-mono",
              colour === "red" ? "text-text-strong" : "text-text-default"
            )}
            data-testid="data-connection-where"
          >
            {barParts(source).join(" : ")}
            {table === null ? null : (
              <>
                {" : "}
                <span className="text-text-strong font-medium" dir="auto">
                  {table}
                </span>
              </>
            )}
          </span>
          <Access source={source} />
        </button>
      </PopoverTrigger>
      <ConnectionCard
        key={source.id}
        at={at}
        source={source}
        canEdit={connected}
        onRemoved={() => setConnectionCard(false)}
      />
    </Popover>
  );
};
