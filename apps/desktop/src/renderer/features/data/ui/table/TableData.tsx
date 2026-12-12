/**
 * The Table tab's Data view (Paper D1/D2): the grid, then a footer with the row count, the staged
 * edits with Discard and Commit ⌘S, "Add n rows to agent session ⌘L" for the selected rows, and
 * Copy as CSV (the selection, else every row).
 */
import {
  Button,
  CopyButton,
  EmptyState,
  Kbd,
  PixelServerIcon,
  showToast,
  useCopyWrite,
} from "@polaris/ui";
import { useEffect, useMemo, useRef } from "react";
import type { GridEditing } from "../../grid/DataGrid.tsx";
import { commandShortcut } from "../../../../../shared/keymap.ts";
import { useCommands } from "../../../../shell/hooks.ts";
import { useDataApi } from "../../data/hooks.tsx";
import { DataGrid } from "../../grid/DataGrid.tsx";
import type { GridColumn } from "../../grid/columns.ts";
import { toCsv } from "../../grid/csv.ts";
import { type GridSelection, selectedRows } from "../../grid/selection.ts";
import { addLabel, useAddPlan, useAddRows } from "../../grid/useAddRows.tsx";
import type { DataRow, DataValue } from "../../grid/value.ts";
import type { DataSessionKey } from "../../model/store.ts";
import { openConnectionCard } from "../connection/cardStore.ts";
import {
  cancelCommit,
  confirmCommit,
  needsConfirm,
  requestCommit,
  writesBlocked,
} from "./edits/commit.ts";
import { ConfirmCommit } from "./edits/ConfirmCommit.tsx";
import { Conflicts } from "./edits/Conflicts.tsx";
import { changesLabel, countStaged } from "./edits/staged.ts";
import { CommitError, StagedBar } from "./edits/StagedBar.tsx";
import { ConfirmView, confirmOf, Footer } from "./edits/views.ts";
import { discardEdits, dropEdit, overwriteEdit, restoreEdits } from "./edits/store.ts";
import type { useTableEdits } from "./edits/useTableEdits.ts";
import { RowsFooter } from "./body.ts";
import { type Pages, ROW_CAP } from "./usePages.ts";

const number = (n: number) => n.toLocaleString("en-US");

const Read = ({ pages }: { readonly pages: Pages }) => {
  const n = pages.rows.length;

  return (
    <>
      <span className="text-text-default tabular font-mono">{number(n)}</span>
      {n === 1 ? " row" : " rows"} · {Math.round(pages.elapsedMs)} ms
      {n >= ROW_CAP ? ` · the first ${number(ROW_CAP)}; filter to see the rest` : null}
    </>
  );
};

const Count = ({
  pages,
  footer,
  onRetry,
}: {
  readonly pages: Pages;
  readonly footer: RowsFooter;
  readonly onRetry: () => void;
}) =>
  RowsFooter.$match(footer, {
    Loading: () => <span>Loading rows…</span>,
    More: () => (
      <span>
        <Read pages={pages} />
        {pages.rows.length < ROW_CAP ? " · more as you scroll" : null}
      </span>
    ),
    All: () => (
      <span>
        <Read pages={pages} />
      </span>
    ),
    MoreFailed: ({ error }) => (
      <span role="alert">
        <Read pages={pages} /> · couldn't read more: {error}{" "}
        <button
          type="button"
          className="text-text-default underline-offset-2 hover:underline"
          data-testid="data-rows-retry"
          onClick={onRetry}
        >
          Try again
        </button>
      </span>
    ),
  });

export interface TableDataProps {
  readonly at: DataSessionKey;
  readonly source: string;
  /** What the rows are, for ⌘L: the table, and its filter when there is one. */
  readonly from: string;
  readonly columns: ReadonlyArray<GridColumn>;
  /** What the rows are (the tab and its filter); a new one closes the grid's inspector and editor. */
  readonly subject: string | null;
  readonly pages: Pages;
  /** The footer the body decided (body.ts), which also says when "No rows" shows. */
  readonly footer: RowsFooter;
  readonly onRetry: () => void;
  /** The tab's edits: the rows as shown (staged values laid over), the grid's editing, commit. */
  readonly edit: ReturnType<typeof useTableEdits>;
  readonly selection: GridSelection;
  readonly onSelectionChange: (selection: GridSelection) => void;
  readonly onMore: () => void;
  readonly onForeignKey: (column: GridColumn, value: DataValue | undefined) => void;
}

export const TableData = (props: TableDataProps) => {
  const { at, source, from, columns, pages, selection, edit } = props;
  const api = useDataApi();
  const shown = edit.rows;
  const add = useAddRows(at);
  const commands = useCommands();
  const write = useCopyWrite();
  const picked = selectedRows(selection);

  const chosen = (): ReadonlyArray<DataRow> =>
    picked.flatMap((i) => (shown[i] === undefined ? [] : [shown[i]]));

  const rows = useMemo(chosen, [selection, shown]);
  const plan = useAddPlan(at, rows.length === 0 ? null : { source, from, columns, rows });
  const addChosen = () => add({ source, from, columns, rows });
  const target = edit.target;
  const commit = () => (target === null ? undefined : void requestCommit(api, target));
  const staged = Footer.$is("Staged")(edit.footer) ? edit.footer : null;
  const commits = staged !== null && staged.hold === null;
  const latest = useRef({ addChosen, count: plan.rows, commit, commits });

  latest.current = { addChosen, count: plan.rows, commit, commits };

  useEffect(() => {
    return commands.register({
      "data.addRowsToSession": {
        run: () => latest.current.addChosen(),
        enabled: () => latest.current.count > 0,
      },
      "data.commitEdits": {
        run: () => latest.current.commit(),
        enabled: () => latest.current.commits,
      },
    });
  }, [commands]);

  // ⌘S in an open editor stages its draft first, then commits what the store holds by then.
  const editing = useMemo(
    (): GridEditing => ({ ...edit.editing, onCommit: () => latest.current.commit() }),
    [edit.editing]
  );

  // What would be sent now decides the confirm: rows leaving the view can take it below two.
  const asks = target !== null && needsConfirm(target.source, { cells: edit.sorted.send });
  const confirm = confirmOf(edit.commit.status, asks);
  const lost = ConfirmView.$is("Lost")(confirm);
  const { tabId } = edit;

  // A confirm that no longer asks for one is cancelled, so it never reopens by itself.
  useEffect(() => {
    if (lost) cancelCommit(at, tabId);
  }, [lost, at, tabId]);

  const csv = () => toCsv(columns, picked.length > 0 ? chosen() : shown);

  const blockedByWrites =
    edit.target === null && edit.source !== null && writesBlocked(edit.source) !== null;

  /** Discard drops every staged edit; more than one can come back from the toast's Undo. */
  const discard = () => {
    const discarded = discardEdits(at, edit.tabId);

    if (discarded.cells.size < 2) return;
    showToast({
      source: "starlight",
      icon: <PixelServerIcon size={16} />,
      title: `Discarded ${changesLabel(countStaged(discarded))}`,
      message: "Nothing was written to the database.",
      action: { label: "Undo", onAction: () => restoreEdits(at, edit.tabId, discarded) },
    });
  };

  return (
    <>
      <DataGrid
        label={from}
        subject={props.subject}
        columns={columns}
        rows={shown}
        isStaged={edit.isStaged}
        editing={editing}
        selection={selection}
        onSelectionChange={props.onSelectionChange}
        onForeignKey={props.onForeignKey}
        onNearEnd={props.onMore}
        onCopy={() => void write(csv())}
        empty={
          RowsFooter.$is("All")(props.footer) ? (
            <EmptyState
              icon={<PixelServerIcon size={24} className="text-text-strong" />}
              title="No rows"
              fact={from.includes(" where ") ? "No row matches the filter" : "The table is empty"}
            />
          ) : undefined
        }
      />
      <Conflicts
        sorted={edit.sorted}
        keyNames={edit.keyNames}
        disabled={staged?.committing ?? false}
        onOverwrite={(cells) => overwriteEdit(at, edit.tabId, cells)}
        onDrop={(ids) => dropEdit(at, edit.tabId, ids)}
      />
      <CommitError footer={edit.footer} keyNames={edit.keyNames} />
      <footer
        data-testid="data-table-footer"
        className="border-hairline text-caption text-text-subtle flex h-11 shrink-0 items-center gap-3 border-t px-3.5"
      >
        <span className="min-w-0 flex-1 truncate">
          <Count pages={pages} footer={props.footer} onRetry={props.onRetry} />
        </span>
        <StagedBar
          footer={edit.footer}
          onConnection={blockedByWrites ? openConnectionCard : null}
          onDiscard={discard}
          onCommit={commit}
        />
        <Button
          size="default"
          variant="ghost"
          disabled={plan.rows === 0}
          onClick={addChosen}
          data-testid="data-add-rows"
          className="text-text-default rounded-full shadow-[inset_0_0_0_1px_var(--color-hairline)]"
          title={picked.length === 0 ? "Select rows to add them" : undefined}
        >
          {addLabel(plan)}
          <Kbd variant="plain">{commandShortcut("data.addRowsToSession")}</Kbd>
        </Button>
        <CopyButton
          text={csv}
          label="Copy as CSV"
          variant="button"
          buttonVariant="ghost"
          buttonSize="default"
        />
      </footer>
      {target === null ? null : (
        <ConfirmCommit
          open={ConfirmView.$is("Shown")(confirm)}
          source={target.source}
          table={target.table.name}
          primaryKey={target.primaryKey}
          staged={{ cells: edit.sorted.send }}
          onCancel={() => cancelCommit(at, edit.tabId)}
          onConfirm={() => void confirmCommit(api, target)}
        />
      )}
    </>
  );
};
