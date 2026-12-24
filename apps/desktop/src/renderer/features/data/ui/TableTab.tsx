/**
 * The Table tab (DESIGN.md, Data: Table tab; Paper D1): the filter well and the Data / Structure
 * toggle, then the grid of the table's rows (paged to the cap) or its structure. A foreign key
 * opens the table it points at, filtered to the row; Back restores the filter it replaced. Cells edit
 * in place and stage until Commit ⌘S (table/edits).
 */
import { type DataSource, TableDetail } from "@polaris/protocol";
import {
  Button,
  ChevronLeftIcon,
  EmptyState,
  PixelServerIcon,
  SegmentedControl,
  showToast,
} from "@polaris/ui";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { SourceLookup, sourceLookupOf, useDataSourcesView, useDescribe } from "../data/hooks.tsx";
import { hostAwayLine } from "./hostAway.ts";
import type { GridColumn } from "../grid/columns.ts";
import { emptySelection } from "../grid/selection.ts";
import type { DataValue } from "../grid/value.ts";
import { openTable } from "../model/store.ts";
import { type DataTab, type TableRef, tableTabId } from "../model/tabs.ts";
import type { DataTabProps } from "./slots.ts";
import { FilterWell } from "./table/FilterWell.tsx";
import { draftKey } from "./table/filterDraft.ts";
import {
  cleanFilter,
  type Engine,
  filterProblem,
  keyFilter,
  qualifiedName,
  tableSql,
} from "./table/sql.ts";
import {
  filterBack,
  followFilter,
  setTableView,
  type TableViewKind,
  useTableView,
} from "./table/state.ts";
import { RowsFooter, rowsRead, TableBody, tableBodyOf } from "./table/body.ts";
import { Structure } from "./table/Structure.tsx";
import { TableData } from "./table/TableData.tsx";
import { forgetWritten } from "./table/edits/store.ts";
import { useTableEdits } from "./table/edits/useTableEdits.ts";
import { usePages } from "./table/usePages.ts";
import { useLoadSpan, useLoadTrace } from "./table/useLoadTrace.ts";

type TableTab = Extract<DataTab, { kind: "table" }>;

export const tableTabTitle = (tab: TableTab) => tab.table;

const VIEWS = [
  { value: "data", label: "Data" },
  { value: "structure", label: "Structure" },
] as const;

const Failed = ({ title, fact }: { readonly title: string; readonly fact: string }) => (
  <div className="grid flex-1 place-items-center" data-testid="data-table-failed">
    <EmptyState
      icon={<PixelServerIcon size={24} className="text-text-strong" />}
      title={title}
      fact={fact}
    />
  </div>
);

const NO_DETAIL_FACT = "The host answered without the table's columns";

const Reading = () => (
  <div className="text-caption text-text-subtle grid flex-1 place-items-center">
    Reading the table…
  </div>
);

interface BodyProps {
  readonly shown: TableBody;
  readonly table: string;
  readonly engine: Engine;
  readonly detail: TableDetail | null;
  readonly onOpenTable: (ref: TableRef) => void;
  readonly rows: (footer: RowsFooter) => ReactNode;
}

/** The body for what `tableBodyOf` decided, one case each. */
const Body = ({ shown, table, engine, detail, onOpenTable, rows }: BodyProps) =>
  TableBody.$match(shown, {
    DescribeFailed: ({ error }) => <Failed title={`Couldn't read ${table}`} fact={error} />,
    NoDetail: () => <Failed title={`Couldn't read ${table}`} fact={NO_DETAIL_FACT} />,
    Describing: () => <Reading />,
    Structure: () =>
      detail === null ? (
        <Reading />
      ) : (
        <Structure detail={detail} engine={engine} onOpenTable={onOpenTable} />
      ),
    FilterProblem: ({ problem }) => <Failed title="The filter can't run" fact={problem} />,
    RowsFailed: ({ error }) => <Failed title="The filter didn't run" fact={error} />,
    Rows: ({ footer }) => rows(footer),
  });

/** The name `data.describe` resolves: Postgres's regclass, quoted per part; MySQL's and SQLite's plain. */
export const describeName = (engine: Engine, ref: TableRef) =>
  engine === "postgres" ? qualifiedName(engine, ref) : ref.name;

/**
 * The source and its engine once the sources are read, so the table is described once, in its
 * own quoting. The engine defaults to Postgres when the source isn't listed. `unread` says why
 * no list could be read (it failed, or the Host is away), so the tab says so, not Reading.
 */
interface ShownSource {
  readonly engine: Engine | null;
  readonly source: DataSource | null;
  readonly unread: string | null;
}

/** Not listed: the table is still read, in Postgres's quoting. */
const UNLISTED: ShownSource = { engine: "postgres", source: null, unread: null };

/** No list to look in yet, or `unread` says why there won't be one. */
const notRead = (unread: string | null): ShownSource => ({ engine: null, source: null, unread });

const listed = (source: DataSource): ShownSource => ({
  engine: source.engine,
  source,
  unread: null,
});

const sourceOf = (lookup: SourceLookup): ShownSource =>
  SourceLookup.$match(lookup, {
    Looking: () => notRead(null),
    Unlisted: ({ error }) => notRead(`Couldn't load data sources: ${error.message}`),
    Away: ({ connection }) => notRead(hostAwayLine(connection)),
    Unchosen: () => UNLISTED,
    Listed: ({ source }) => listed(source),
    Gone: () => UNLISTED,
  });

const useSource = (at: DataTabProps<TableTab>["at"], name: string): ShownSource =>
  sourceOf(sourceLookupOf(useDataSourcesView(at).view, name));

/** Why a foreign key wasn't followed, said where the user is looking. */
const cantFollow = (reason: string) =>
  showToast({
    source: "starlight",
    icon: <PixelServerIcon size={16} />,
    title: "This key can't be followed",
    message: reason,
  });

export const TableTabBody = ({ at, tab }: DataTabProps<TableTab>) => {
  const { filter, view, back } = useTableView(at, tab.id);
  const { engine: known, source, unread } = useSource(at, tab.sourceId);
  const engine = known ?? "postgres";

  const load = useLoadSpan(
    known === null
      ? null
      : { source: tab.sourceId, table: `${tab.ref.schema}.${tab.ref.name}`, engine: known }
  );

  const described = useDescribe(
    at,
    known === null ? null : { source: tab.sourceId, table: describeName(known, tab.ref) },
    0,
    load.trace
  );

  const detail =
    described.status === "ready" && described.value instanceof TableDetail ? described.value : null;

  const where = cleanFilter(filter);
  const problem = filterProblem(engine, where);
  const key = detail === null || problem !== null ? null : `${tab.id}\u0000${where}`;

  const request = useMemo(() => {
    if (key === null || detail === null) return null;
    const orderBy = detail.columns.filter((c) => c.pk).map((c) => c.name);

    return {
      key,
      source: tab.sourceId,
      sql: (limit: number, offset: number) =>
        tableSql({ engine, table: tab.ref, filter: where, orderBy, limit, offset }),
    };
  }, [key, detail, engine, tab.sourceId, tab.ref, where]);

  const { pages, more, retry, read } = usePages(at, request, load.trace);

  const describeError = unread ?? (described.status === "failed" ? described.error.message : null);

  const describedStatus = unread === null ? described.status : "failed";

  const shown = useMemo(
    () =>
      tableBodyOf({
        described: describedStatus,
        describeError,
        detail: detail !== null,
        view,
        problem,
        pages: pages.status,
        pagesError: pages.error?.message ?? null,
        rows: pages.rows.length > 0,
        done: pages.done,
      }),
    [describedStatus, describeError, detail, view, problem, pages]
  );

  useLoadTrace(load, {
    described: described.status,
    describeError,
    detail: detail !== null,
    problem,
    pages,
  });
  const [selection, setSelection] = useState({ key, value: emptySelection });
  const current = selection.key === key ? selection.value : emptySelection;

  // Rows read again hold what a commit wrote; the written overlay only bridges until then.
  const { hostKey, sessionId } = at;

  useEffect(() => {
    forgetWritten({ hostKey, sessionId }, tab.id);
  }, [hostKey, sessionId, tab.id, key]);

  const columns = useMemo((): ReadonlyArray<GridColumn> => {
    const typed = detail?.columns ?? [];
    const shown = pages.columns ?? typed;

    return shown.map(({ name, type }) => {
      const fk = typed.find((c) => c.name === name)?.fk ?? null;

      return { name, type, fk };
    });
  }, [detail, pages.columns]);

  const names = useMemo(() => columns.map((c) => c.name), [columns]);

  const edit = useTableEdits({
    at,
    tabId: tab.id,
    table: tab.ref,
    detail,
    source,
    columns: names,
    rows: pages.rows,
    ready: rowsRead(shown),
  });

  /** Another schema's table keeps its schema in the title; so does every table where this one does. */
  const titleOf = (ref: TableRef) =>
    ref.schema === tab.ref.schema && tab.table === tab.ref.name
      ? ref.name
      : `${ref.schema}.${ref.name}`;

  const openRef = (ref: TableRef) => openTable(tab.sourceId, ref, at, titleOf(ref));

  const openKey = (column: GridColumn, value: DataValue | undefined) => {
    if (column.fk == null) return;
    const ref = { schema: column.fk.schema, name: column.fk.table };
    const followed = keyFilter(engine, column.fk.column, value);

    if ("reason" in followed) return cantFollow(followed.reason);
    openRef(ref);
    followFilter(at, tableTabId(tab.sourceId, ref), followed.filter);
  };

  const rows = (footer: RowsFooter) => (
    <TableData
      at={at}
      source={tab.sourceId}
      from={where === "" ? tab.table : `${tab.table} where ${where}`}
      columns={columns}
      subject={`${key}\u0000${read}`}
      pages={pages}
      footer={footer}
      onRetry={retry}
      edit={edit}
      selection={current}
      onSelectionChange={(value) => setSelection({ key, value })}
      onMore={more}
      onForeignKey={openKey}
    />
  );

  return (
    <div data-testid="data-table-tab" className="flex min-h-0 flex-1 flex-col">
      <div className="border-hairline flex h-12 shrink-0 items-center gap-2.5 border-b px-3">
        {back.length === 0 ? null : (
          <Button
            size="sm"
            variant="ghost"
            data-testid="data-filter-back"
            title={`Back to ${back.at(-1) === "" ? "every row" : `WHERE ${back.at(-1)}`}`}
            onClick={() => filterBack(at, tab.id)}
          >
            <ChevronLeftIcon size={16} />
            Back
          </Button>
        )}
        <FilterWell
          draftKey={draftKey(at, tab.id)}
          engine={engine}
          columns={columns}
          value={filter}
          onApply={(next) => setTableView(at, tab.id, { filter: next })}
        />
        <SegmentedControl<TableViewKind>
          aria-label="Show"
          options={VIEWS}
          value={view}
          onValueChange={(next) => setTableView(at, tab.id, { view: next })}
        />
      </div>
      <Body
        shown={shown}
        table={tab.table}
        engine={engine}
        detail={detail}
        onOpenTable={(ref) => openRef(ref)}
        rows={rows}
      />
    </div>
  );
};
