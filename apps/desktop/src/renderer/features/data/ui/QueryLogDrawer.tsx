/**
 * The Query Log drawer under the grid (DESIGN.md, Data → Query Log; Paper D1): one row per Query,
 * scoped to the open table or source, the needs-you row marked, and any row re-runs in a SQL tab.
 */
import type { QueryLogEntry } from "@polaris/protocol";
import { ResourceView } from "@polaris/view-state";
import {
  ChevronDownIcon,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  hueVar,
  Kicker,
} from "@polaris/ui";
import { Data } from "effect";
import { useMemo, useState } from "react";
import { age } from "../../../shell/copy.ts";
import { useNow } from "../../../shell/useNow.ts";
import { sourcesIn, type SourcesView, useDataSourcesView, useQueryLog } from "../data/hooks.tsx";
import {
  authorText,
  drawerKicker,
  type LogRow,
  type LogScope,
  resultText,
  runsOnOpen,
  scopedRows,
} from "../model/queryLog.ts";
import { type DataSessionKey, dataSessionKey, dataTabsStore, openSqlTab } from "../model/store.ts";
import type { DataTab } from "../model/tabs.ts";
import { queueRun, useSqlSource } from "../sql/state.ts";
import { hostAwayLine } from "./hostAway.ts";
import { useLogLookups } from "./sidebar/useLogLookups.ts";
import type { DataSlotProps } from "./slots.ts";

/** "This ran on app, which is gone or renamed. Choose a data source to run it." */
export const goneSourceNotice = (name: string) =>
  `This ran on ${name}, which is gone or renamed. Choose a data source to run it.`;

/** Why a re-run opened with no source when no list could be looked in. */
const unreadNotice = (view: SourcesView) =>
  ResourceView.$match(view, {
    Failed: ({ error }) =>
      `Couldn't load data sources: ${error.message}. Choose a data source to run it.`,
    Away: ({ connection }) =>
      `${hostAwayLine(connection)}. Choose a data source to run it once it's back.`,
    Loading: () => "The data sources aren't read yet. Choose a data source to run it.",
    Ready: () => undefined,
    Empty: () => undefined,
  });

/**
 * Opens the query in a new SQL tab on the source it ran on, found by id, with its params, running
 * it when it's a plain read. With no such source, or no list to look in, it opens with none chosen,
 * not running, and says why.
 */
export const rerunInSqlTab = (at: DataSessionKey, entry: QueryLogEntry, view: SourcesView) => {
  const sources = sourcesIn(view);
  const source = sources?.find((s) => s.id === entry.source.id);
  const params = entry.params ?? [];

  if (source === undefined) {
    const notice = sources === null ? unreadNotice(view) : goneSourceNotice(entry.source.name);

    openSqlTab(entry.sql, "", at, params, notice);

    return;
  }

  openSqlTab(entry.sql, source.name, at, params);
  const opened = dataTabsStore.getState().sessions[dataSessionKey(at)]?.active;

  if (opened != null && runsOnOpen(entry.sql)) queueRun(at, opened);
};

const NONE: ReadonlyArray<QueryLogEntry> = [];

/** "all", "you", or one Agent Session's id. */
type Filter = string;

/** Each Agent Session with a row here, by id, with its title. */
const sessionsIn = (rows: ReadonlyArray<LogRow>) => {
  const sessions = new Map<string, string>();

  for (const row of rows)
    if (row.author.kind !== "user" && row.entry.author.kind !== "user")
      sessions.set(row.entry.author.sessionId, row.author.title);

  return sessions;
};

/** The filter as it applies here: a session with no rows in this scope reads as every session. */
export const filterIn = (filter: Filter, sessions: ReadonlyMap<string, string>): Filter =>
  filter === "all" || filter === "you" || sessions.has(filter) ? filter : "all";

/** The drawer's body (03-8, ADR 0145), decided once from whether it's open, the log and its rows. */
export type DrawerBody = Data.TaggedEnum<{
  Collapsed: Record<never, never>;
  Reading: Record<never, never>;
  Failed: { readonly error: string };
  Empty: Record<never, never>;
  Rows: Record<never, never>;
}>;

export const DrawerBody = Data.taggedEnum<DrawerBody>();

export interface DrawerInput {
  readonly open: boolean;
  readonly log: "loading" | "ready" | "failed";
  readonly error: string;
  /** Rows in scope that pass the filter. */
  readonly shown: number;
}

export const drawerOf = ({ open, log, error, shown }: DrawerInput): DrawerBody => {
  if (!open) return DrawerBody.Collapsed();

  if (log === "failed") return DrawerBody.Failed({ error });

  if (log === "loading") return DrawerBody.Reading();

  return shown === 0 ? DrawerBody.Empty() : DrawerBody.Rows();
};

/** The header: a count only of rows read; a log still reading or that failed has none. */
export const kickerOf = (scope: LogScope | null, log: DrawerInput["log"], shown: number) =>
  log === "ready"
    ? drawerKicker(scope, shown)
    : ["Query log", ...(scope === null ? [] : [scope.table ?? scope.source])].join(" · ");

const sessionOf = (row: LogRow) =>
  row.entry.author.kind === "user" ? null : row.entry.author.sessionId;

const matches = (row: LogRow, filter: Filter) => {
  if (filter === "all") return true;

  if (filter === "you") return row.author.kind === "user";

  return sessionOf(row) === filter;
};

const Dot = ({ row }: { readonly row: LogRow }) => {
  const { author } = row;

  if (author.kind === "user" || author.harness === null)
    return (
      <span aria-hidden="true" className="border-text-subtle size-2 shrink-0 rounded-full border" />
    );

  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-2 shrink-0 rounded-full",
        author.kind === "outside" && "opacity-(--opacity-dimmed)"
      )}
      style={{ backgroundColor: hueVar(author.harness) }}
    />
  );
};

const Row = ({ row, now, onRun }: { row: LogRow; now: number; onRun: () => void }) => (
  <li>
    <button
      type="button"
      onClick={onRun}
      data-testid="data-query-log-row"
      data-status={row.state}
      title={row.entry.error ?? row.entry.sql}
      className="group/row hover:bg-fill-hover focus-visible:outline-starlight flex h-(--spacing-row) w-full cursor-default items-center gap-3 rounded-[8px] px-2 text-left focus-visible:outline-2"
    >
      <Dot row={row} />
      <span
        className={cn(
          "text-code min-w-0 flex-1 truncate font-mono",
          row.author.kind === "outside" ? "text-text-subtle" : "text-text-default"
        )}
      >
        {row.author.kind === "outside" ? row.author.command : row.sql}
      </span>
      <span
        className={cn(
          "text-caption w-56 shrink-0 truncate",
          row.state === "needs-you" ? "text-needs-you-text" : "text-text-subtle"
        )}
      >
        {authorText(row)}
      </span>
      <span
        className={cn(
          "text-caption tabular w-16 shrink-0 text-right font-mono",
          row.state === "failed" ? "text-failed-text" : "text-text-subtle"
        )}
      >
        {resultText(row)}
      </span>
      <span className="text-caption text-text-faint tabular w-10 shrink-0 text-right font-mono">
        <span className="group-hover/row:hidden group-focus-visible/row:hidden">
          {age(row.entry.at, now)}
        </span>
        <span className="text-text-strong hidden group-hover/row:inline group-focus-visible/row:inline">
          Run
        </span>
      </span>
    </button>
  </li>
);

const FIXED = new Map([
  ["all", "All sessions"],
  ["you", "You"],
]);

const FilterMenu = ({
  sessions,
  filter,
  onFilter,
}: {
  sessions: ReadonlyMap<string, string>;
  /** The filter as it applies here (`filterIn`). */
  filter: Filter;
  onFilter: (filter: Filter) => void;
}) => {
  const label = FIXED.get(filter) ?? sessions.get(filter) ?? "";

  const agents = [...sessions];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="text-caption text-text-subtle hover:text-text-default flex items-center gap-1 rounded-full px-2 py-1">
        {label}
        <ChevronDownIcon size={12} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => onFilter("all")}>All sessions</DropdownMenuItem>
        {agents.map(([id, title]) => (
          <DropdownMenuItem key={id} onSelect={() => onFilter(id)}>
            {title}
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem onSelect={() => onFilter("you")}>You</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

const scopeOf = (active: DataTab | null, sqlSource: string | null): LogScope | null => {
  if (active === null) return null;

  if (active.kind === "table") return { source: active.sourceId, table: active.table };

  const source = sqlSource ?? active.sourceId;

  // A SQL tab with no source chosen shows every Query.
  return source === "" ? null : { source };
};

const Note = ({ children }: { readonly children: string }) => (
  <p className="text-caption text-text-subtle px-4 pb-3">{children}</p>
);

export const QueryLogDrawer = ({ at, hostKey, active }: DataSlotProps) => {
  const log = useQueryLog(at);
  const { view: sources } = useDataSourcesView(at);
  const lookups = useLogLookups(hostKey);
  const sqlSource = useSqlSource(at, active);
  const scope = useMemo(() => scopeOf(active, sqlSource), [active, sqlSource]);
  const now = useNow();
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState(true);
  const entries = log.status === "ready" ? log.value : NONE;
  const rows = useMemo(() => scopedRows(entries, lookups, scope), [entries, lookups, scope]);
  const sessions = useMemo(() => sessionsIn(rows), [rows]);
  const applied = filterIn(filter, sessions);
  const shown = rows.filter((row) => matches(row, applied));

  const body = drawerOf({
    open,
    log: log.status,
    error: log.status === "failed" ? log.error.message : "",
    shown: shown.length,
  });

  return (
    <section
      aria-label="Query log"
      data-testid="data-query-log"
      className="border-hairline flex shrink-0 flex-col border-t"
    >
      <header className="flex h-9 shrink-0 items-center gap-2 pr-2 pl-4">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="flex min-w-0 flex-1 cursor-default items-center gap-1.5 text-left"
        >
          <Kicker className="truncate">{kickerOf(scope, log.status, shown.length)}</Kicker>
        </button>
        {DrawerBody.$is("Collapsed")(body) ? null : (
          <FilterMenu sessions={sessions} filter={applied} onFilter={setFilter} />
        )}
      </header>
      {DrawerBody.$match(body, {
        Collapsed: () => null,
        Failed: ({ error }) => <Note>{`Couldn't read the query log: ${error}`}</Note>,
        Reading: () => <Note>Reading the query log…</Note>,
        Empty: () => <Note>No queries here yet</Note>,
        Rows: () => (
          <ul className="flex max-h-[calc(var(--spacing-row)*5+8px)] flex-col overflow-y-auto px-2 pb-2">
            {shown.map((row) => (
              <Row
                key={row.entry.id}
                row={row}
                now={now}
                onRun={() => rerunInSqlTab(at, row.entry, sources)}
              />
            ))}
          </ul>
        ),
      })}
    </section>
  );
};
