/**
 * The SQL tab (DESIGN.md, Data → SQL tab; Paper D2): the run bar, the editor completing from the
 * chosen Data Source's schema (ENG-649), and the results under it.
 */
import { useEffect } from "react";
import {
  SourceLookup,
  sourceLookupOf,
  sourcesIn,
  useDataApi,
  useDataSourcesView,
} from "../data/hooks.tsx";
import { dataSessionKey } from "../model/store.ts";
import { formatSql } from "../sql/language.ts";
import {
  cancelSqlRun,
  readSqlTab,
  runSqlTab,
  setSqlSource,
  setSqlText,
  type SqlTab,
  takeQueuedRun,
  unbindSqlParams,
  useSqlTab,
} from "../sql/state.ts";
import { reloadSchema, useCatalog } from "../sql/useCatalog.ts";
import type { DataTabProps } from "./slots.ts";
import { Results } from "./sql/Results.tsx";
import { RunBar } from "./sql/RunBar.tsx";
import { editedTab, formatTab, useFormatProblem } from "./sql/format.ts";
import { SqlEditor } from "./sql/SqlEditor.tsx";

export const sqlTabTitle = (tab: SqlTab) => tab.title;

/** One body per tab: its editor, undo history and Format never carry over to another tab. */
export const SqlTabBody = ({ at, tab }: DataTabProps<SqlTab>) => (
  <SqlTabView key={`${dataSessionKey(at)}\u0000${tab.id}`} at={at} tab={tab} />
);

const SqlTabView = ({ at, tab }: DataTabProps<SqlTab>) => {
  const api = useDataApi();
  const formatKey = `${dataSessionKey(at)}\u0000${tab.id}`;
  const state = useSqlTab(at, tab);
  const { view } = useDataSourcesView(at);
  const list = sourcesIn(view) ?? [];
  const lookup = sourceLookupOf(view, state.source);
  const source = SourceLookup.$is("Listed")(lookup) ? lookup.source : undefined;
  const listed = source !== undefined;
  // A source that isn't listed has no schema to read: its name finds nothing to complete from.
  const catalog = useCatalog(at, listed ? state.source : "", state.text);
  const formatProblem = useFormatProblem(formatKey);

  // Run, ⌘↵ and a queued re-run all go through this one gate: only on a listed source.
  const run = () => {
    if (source !== undefined) runSqlTab(api, at, tab);
  };

  const { run: last } = state;
  const running = last.status === "running";

  const cancel = () => {
    if (!running) return false;
    cancelSqlRun(at, tab);

    return true;
  };

  // A re-run from the Query Log opens this tab with its query already running.
  // It waits while the list is read; a source gone by then drops it unrun.
  const looking = SourceLookup.$is("Looking")(lookup);

  useEffect(() => {
    if (!looking && takeQueuedRun(at, tab.id) && listed) runSqlTab(api, at, tab);
  }, [api, at, tab, looking, listed]);

  const format = () =>
    formatTab(
      formatKey,
      state.text,
      (text) => formatSql(text, source?.engine ?? "postgres"),
      () => readSqlTab(at, tab).text,
      (text) => setSqlText(at, tab, text)
    );

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-testid="data-sql-tab"
      onKeyDown={(e) => {
        if (e.key === "Escape" && cancel()) e.preventDefault();
      }}
    >
      <RunBar
        sources={list}
        source={lookup}
        catalog={catalog}
        running={running}
        params={state.params}
        onUnbind={() => unbindSqlParams(at, tab)}
        formatProblem={formatProblem}
        onSource={(name) => setSqlSource(at, tab, name)}
        onFormat={() => void format()}
        onRun={run}
        onCancel={cancel}
        onReloadSchema={() => reloadSchema(at, state.source)}
      />
      {state.notice === null ? null : (
        <p
          role="status"
          data-testid="data-sql-notice"
          className="text-caption text-text-subtle border-hairline border-b px-4 py-2"
        >
          {state.notice}
        </p>
      )}
      <div className="flex h-[40%] min-h-[120px] shrink-0 flex-col">
        <SqlEditor
          text={state.text}
          engine={source?.engine ?? "postgres"}
          catalog={catalog.status === "ready" ? catalog.catalog : null}
          error={
            last.status === "failed" && last.span !== null && last.sql === state.text
              ? { span: last.span, message: last.error.message }
              : null
          }
          onChange={(text) => {
            setSqlText(at, tab, text);
            editedTab(formatKey, text);
          }}
          onRun={run}
          onCancel={cancel}
          label={`${tab.title} on ${state.source}`}
        />
      </div>
      <div className="border-hairline flex min-h-0 flex-1 flex-col border-t">
        <Results at={at} source={state.source} run={last} />
      </div>
    </div>
  );
};
