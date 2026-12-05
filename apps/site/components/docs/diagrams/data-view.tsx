"use client";

/**
 * The Data view (⌘4; apps/desktop features/data): sources or the query log in the sidebar, the
 * connection bar, a table tab with a staged edit and a SQL tab whose rows ⌘L adds to the draft.
 */
import { Button, cn, Kbd, Kicker, PixelCheckIcon, SegmentedControl } from "@polaris/ui";
import { useState } from "react";
import { QueryLog, SourcesTree } from "./data-sidebar";
import { ModeFrame, SidebarHeader, StatusBar } from "./mode-frame";

type Tab = "table" | "sql";

type Cell = string | null;

const COLUMNS = [
  { name: "number", type: "text" },
  { name: "customer_id", type: "uuid", link: true },
  { name: "status", type: "invoice_status" },
  { name: "total_cents", type: "int8", number: true },
  { name: "currency", type: "char(3)" },
] as const;

const ROWS: readonly (readonly Cell[])[] = [
  ["INV-1042", "c7e1…2a90", "overdue", "48000", "EUR"],
  ["INV-1043", "1f4b…c3d2", "overdue", "184000", "USD"],
  ["INV-1051", "c7e1…2a90", "overdue", "12500", null],
  ["INV-1060", "9a02…77e1", "overdue", "96000", null],
];

/** The SQL tab's query and what it returned. */
const SQL = "select number, total_cents, currency\nfrom invoices\nwhere currency is null";

const SQL_ROWS: readonly (readonly Cell[])[] = [
  ["INV-1051", "12500", null],
  ["INV-1060", "96000", null],
  ["INV-1077", "30200", null],
  ["INV-1080", "7400", null],
];

const STAGED = { row: 1, column: 3, value: "192000" } as const;

function CellText({ value, staged }: { readonly value: Cell; readonly staged: boolean }) {
  if (value === null) return <span className="text-text-subtle italic">NULL</span>;

  return <span className={cn(staged && "text-git-modified-text")}>{value}</span>;
}

function Grid({
  columns,
  rows,
  staged,
}: {
  readonly columns: readonly {
    readonly name: string;
    readonly type: string;
    readonly number?: boolean;
    readonly link?: boolean;
  }[];
  readonly rows: readonly (readonly Cell[])[];
  readonly staged?: typeof STAGED | null;
}) {
  return (
    <div className="overflow-x-auto" tabIndex={0} role="group" aria-label="Rows">
      <table
        className={cn(
          "text-code-inline w-full border-collapse font-mono",
          columns.length > 3 && "min-w-[520px]"
        )}
      >
        <thead>
          <tr className="border-hairline border-b">
            {columns.map((c) => (
              <th
                key={c.name}
                className={cn(
                  "h-8 px-3 text-left font-normal whitespace-nowrap",
                  c.number && "text-right"
                )}
              >
                <span className="text-text-strong">{c.name}</span>{" "}
                <span className="text-text-subtle">{c.type}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={row[0]} className="border-hairline border-b last:border-b-0">
              {row.map((cell, c) => {
                const on = staged?.row === r && staged.column === c;
                const column = columns[c];

                return (
                  <td
                    key={column?.name}
                    className={cn(
                      "text-text-default h-8 px-3 whitespace-nowrap",
                      column?.number && "tabular text-right",
                      column?.link && "text-starlight-text",
                      on && "bg-git-modified/12 ring-git-modified/40 ring-1 ring-inset"
                    )}
                  >
                    <CellText value={on ? staged.value : cell} staged={on} />
                    {column?.link ? " →" : null}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ConnectionBar() {
  return (
    <div className="bg-well ring-hairline mx-2 mt-2 flex min-h-8 flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-[8px] px-3 py-1 ring-1 ring-inset">
      <Kicker>LOCAL</Kicker>
      <span className="text-code-inline text-text-default min-w-0 font-mono">
        postgres 16.4 · localhost:5432 · ledger_overdue · public.invoices
      </span>
      <span className="text-caption text-text-subtle ml-auto">Agents read · writes ask you</span>
    </div>
  );
}

function TableTab() {
  const [commit, setCommit] = useState<"staged" | "committed" | "discarded">("staged");

  return (
    <>
      <div className="bg-well text-code-inline text-text-subtle mx-2 mt-2 rounded-[8px] px-3 py-1.5 font-mono">
        WHERE <span className="text-text-default">status = &apos;overdue&apos;</span>
      </div>
      <div className="mt-2">
        <Grid columns={COLUMNS} rows={ROWS} staged={commit === "staged" ? STAGED : null} />
      </div>
      <StatusBar>
        <span className="flex-1">invoices · 4 rows</span>
        {commit === "staged" ? (
          <>
            <span className="text-git-modified-text flex items-center gap-1.5" role="status">
              <span className="bg-git-modified size-1.5 rounded-full" />1 change staged · 1 row
            </span>
            <Button size="sm" variant="ghost" onClick={() => setCommit("discarded")}>
              Discard
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setCommit("committed")}>
              Commit <Kbd variant="plain">⌘S</Kbd>
            </Button>
          </>
        ) : (
          <span role="status">
            {commit === "committed" ? "Committed 1 change · 1 row" : "Edits discarded"}
          </span>
        )}
      </StatusBar>
    </>
  );
}

function SqlTab() {
  const [added, setAdded] = useState(false);

  return (
    <>
      <div className="border-hairline flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2">
        <span className="border-hairline text-label text-text-strong flex h-7 items-center gap-2 rounded-full border px-3">
          app <span className="text-micro text-text-subtle font-mono">postgres · local</span>
        </span>
        <span className="text-caption text-text-subtle order-last basis-full @[520px]:order-none @[520px]:flex-1 @[520px]:basis-auto">
          Schema loaded 4s ago · 7 tables
        </span>
        <span className="text-label text-text-subtle">Format</span>
        <span className="border-hairline text-label text-text-strong flex h-7 items-center gap-2 rounded-full border px-3">
          Run <Kbd variant="plain">⌘↵</Kbd>
        </span>
      </div>
      <pre className="text-code-inline text-text-default border-hairline border-b px-4 py-3 font-mono whitespace-pre-wrap">
        {SQL}
      </pre>
      <div className="flex flex-wrap items-center gap-2 py-2 pr-2 pl-4">
        <Kicker className="flex-1">Results · 4 rows · 4 ms</Kicker>
        <Button
          size="sm"
          variant="secondary"
          className="rounded-full"
          onClick={() => setAdded(true)}
        >
          Add 4 rows to agent session <Kbd variant="plain">⌘L</Kbd>
        </Button>
        <Button size="sm" variant="ghost">
          Copy as CSV
        </Button>
      </div>
      <div className="border-hairline border-t">
        <Grid columns={[COLUMNS[0], COLUMNS[3], COLUMNS[4]]} rows={SQL_ROWS} />
      </div>
      <div aria-live="polite" className="px-3 pb-3 empty:hidden">
        {added ? (
          <div className="bg-raised border-hairline mt-2 flex items-start gap-2.5 rounded-[10px] border px-3 py-2.5">
            <PixelCheckIcon size={16} className="text-starlight mt-0.5 shrink-0" />
            <span className="flex flex-col">
              <span className="text-label text-text-strong">
                Added 4 rows to Fix overdue totals
              </span>
              <span className="text-caption text-text-subtle">
                It&apos;s in the composer; nothing is sent yet.
              </span>
            </span>
          </div>
        ) : null}
      </div>
    </>
  );
}

const TABS: readonly { readonly id: Tab; readonly title: string }[] = [
  { id: "table", title: "invoices" },
  { id: "sql", title: "Query 1" },
];

export function DataView() {
  const [view, setView] = useState<"sources" | "log">("log");
  const [tab, setTab] = useState<Tab>("sql");

  return (
    <ModeFrame
      label="The Data view: data sources, a SQL tab and the query log"
      mode="Data"
      sidebar={
        <>
          <SidebarHeader />
          <SegmentedControl
            aria-label="Sources or query log"
            variant="fill"
            value={view}
            onValueChange={setView}
            options={[
              { value: "sources", label: "Sources" },
              { value: "log", label: "Query log" },
            ]}
          />
          {view === "sources" ? <SourcesTree /> : <QueryLog />}
        </>
      }
    >
      <ConnectionBar />
      <div role="tablist" aria-label="Open tables and queries" className="flex gap-1 px-2 pt-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              "text-label focus-visible:outline-starlight flex h-[30px] cursor-default items-center rounded-full px-3 focus-visible:outline-2",
              tab === t.id
                ? "bg-fill-selected text-text-strong"
                : "text-text-subtle hover:bg-fill-hover hover:text-text-default"
            )}
          >
            {t.title}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="flex flex-col">
        {tab === "table" ? <TableTab /> : <SqlTab />}
      </div>
    </ModeFrame>
  );
}
