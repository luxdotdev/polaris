"use client";

import { cn } from "@polaris/ui";
import { type KeyboardEvent, useState } from "react";
import {
  type Action,
  type ActionId,
  actionsFor,
  Keys,
  keysOf,
  PinGlyph,
  PolarisMark,
  type Row,
  ROWS,
  SECTIONS,
  StateGlyph,
  StateTag,
} from "./raycast-parts";

type Change = { readonly rows?: readonly Row[]; readonly toast: string };

const update = (rows: readonly Row[], id: string, patch: Partial<Row>) =>
  rows.map((row) => (row.id === id ? { ...row, ...patch } : row));

/** What an action does to the list, and the toast Raycast shows for it. */
function run(action: ActionId, row: Row, rows: readonly Row[]): Change {
  switch (action) {
    case "open":
      return { toast: `Opening ${row.title} in Polaris` };
    case "send":
      return {
        rows: update(rows, row.id, { state: "working", subtitle: "Run the tests again" }),
        toast: "Turn sent",
      };
    case "approve":
    case "deny":
      return {
        rows: update(rows, row.id, {
          state: "working",
          command: null,
          subtitle: "Make the login test pass every time",
        }),
        toast: action === "approve" ? "Approved" : "Denied",
      };
    case "interrupt":
      return { rows: update(rows, row.id, { state: "idle", command: null }), toast: "Interrupted" };
    case "pin":
      return {
        rows: update(rows, row.id, { pinned: !row.pinned }),
        toast: row.pinned ? "Unpinned" : "Pinned",
      };
    case "copy":
      return { toast: "Copied to clipboard" };
    case "details":
      return { toast: "" };
  }
}

const matches = (row: Row, query: string) =>
  [row.title, row.workspace, row.host, row.harness].some((text) =>
    text.toLowerCase().includes(query.trim().toLowerCase())
  );

function ordered(rows: readonly Row[], query: string) {
  return SECTIONS.map((section) => ({
    ...section,
    rows: rows
      .filter((row) => row.state === section.state && matches(row, query))
      .toSorted((a, b) => Number(b.pinned) - Number(a.pinned)),
  })).filter((section) => section.rows.length > 0);
}

function Item({
  row,
  selected,
  detail,
  onSelect,
}: {
  readonly row: Row;
  readonly selected: boolean;
  readonly detail: boolean;
  readonly onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      onClick={onSelect}
      className={cn(
        "flex h-10 w-full items-center gap-2.5 rounded-[8px] px-2.5 text-left",
        selected ? "bg-fill-selected" : "hover:bg-fill-hover"
      )}
    >
      <StateGlyph state={row.state} />
      <span className="text-text-strong max-w-[60%] shrink-0 truncate text-[13.5px]">
        {row.title}
      </span>
      <span className="text-text-subtle min-w-0 flex-1 truncate text-[13px]">
        {detail ? "" : row.subtitle}
      </span>
      {row.pinned ? <PinGlyph /> : null}
      <StateTag state={row.state} />
      {detail ? null : (
        <>
          <span className="text-text-subtle hidden shrink-0 text-[12px] @[520px]:inline">
            {row.workspace}
          </span>
          <span className="text-text-subtle hidden shrink-0 text-[12px] @[640px]:inline">
            {row.host}
          </span>
          <span className="text-text-subtle hidden w-7 shrink-0 text-right text-[12px] @[440px]:inline">
            {row.ago}
          </span>
        </>
      )}
    </button>
  );
}

function Meta({ title, value }: { readonly title: string; readonly value: string }) {
  return (
    <div className="flex justify-between gap-3 py-1 text-[12px]">
      <span className="text-text-subtle">{title}</span>
      <span className="text-text-default truncate">{value}</span>
    </div>
  );
}

function Detail({ row }: { readonly row: Row }) {
  return (
    <div className="border-hairline hidden w-[48%] flex-col gap-3 overflow-hidden border-l p-4 @[560px]:flex">
      <p className="text-text-strong text-[15px] font-semibold">{row.title}</p>
      {row.command === null ? (
        <>
          <p className="text-text-strong text-[12.5px] font-semibold">Last turn</p>
          <p className="text-text-default border-hairline border-l-2 pl-2.5 text-[12.5px]">
            {row.subtitle}
          </p>
        </>
      ) : (
        <>
          <p className="text-[12.5px]">
            <span className="text-text-strong font-semibold">Needs you</span>
            <span className="text-text-default"> · {row.subtitle}</span>
          </p>
          <pre className="bg-surface-sunken text-text-default rounded-[6px] px-2.5 py-2 font-mono text-[11.5px] whitespace-pre-wrap">
            {row.command}
          </pre>
        </>
      )}
      <div className="divide-hairline border-hairline mt-auto flex flex-col divide-y border-t pt-1">
        <Meta title="Harness" value={row.harness} />
        <Meta title="Permission mode" value="Supervised" />
        <Meta title="Workspace" value={row.workspace} />
        <Meta title="Host" value={row.host} />
        <Meta title="Turns" value={String(row.turns)} />
      </div>
    </div>
  );
}

function Panel({
  sections,
  onRun,
}: {
  readonly sections: readonly (readonly Action[])[];
  readonly onRun: (id: ActionId) => void;
}) {
  return (
    <div
      role="menu"
      aria-label="Actions"
      className="border-hairline bg-surface-raised absolute right-2 bottom-12 z-10 w-[min(270px,calc(100%-16px))] rounded-[10px] border p-1.5 shadow-[0_12px_32px_rgb(0_0_0/0.28)]"
    >
      {sections.map((actions, i) => (
        <div
          key={actions[0]?.id ?? i}
          className={cn(i > 0 && "border-hairline mt-1 border-t pt-1")}
        >
          {actions.map((action) => (
            <button
              key={action.id}
              type="button"
              role="menuitem"
              onClick={() => onRun(action.id)}
              className="hover:bg-fill-selected flex h-8 w-full items-center gap-2 rounded-[6px] px-2 text-left"
            >
              <span className="text-text-strong flex-1 truncate text-[13px]">{action.title}</span>
              <Keys keys={action.keys} />
            </button>
          ))}
        </div>
      ))}
      <div className="border-hairline text-text-subtle mt-1 border-t px-2 pt-2 pb-1 text-[12px]">
        Search for actions…
      </div>
    </div>
  );
}

/** Raycast running Search Agent Sessions: ↑ ↓ to move, ↵ to open, ⌘K for the action panel. */
export function RaycastWindow() {
  const [rows, setRows] = useState<readonly Row[]>(ROWS);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState(ROWS[0]?.id ?? "");
  const [panel, setPanel] = useState(false);
  const [detail, setDetail] = useState(false);
  const [toast, setToast] = useState("");

  const sections = ordered(rows, query);
  const visible = sections.flatMap((section) => section.rows);
  const selected = visible.find((row) => row.id === selectedId) ?? visible[0];
  const actions = selected === undefined ? [] : actionsFor(selected, detail);

  const perform = (id: ActionId) => {
    if (selected === undefined) return;

    const change = run(id, selected, rows);

    if (id === "details") setDetail((d) => !d);

    if (change.rows !== undefined) setRows(change.rows);
    setToast(change.toast);
    setPanel(false);
  };

  const move = (by: number) => {
    const at = visible.findIndex((row) => row.id === selected?.id);
    const next = visible[Math.max(0, Math.min(visible.length - 1, at + by))];

    if (next !== undefined) setSelectedId(next.id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const keys = keysOf(event);
    const action = actions.flat().find((a) => a.keys === keys);

    const handled =
      event.key === "ArrowDown" ||
      event.key === "ArrowUp" ||
      event.key === "Escape" ||
      keys === "⌘K" ||
      action !== undefined;

    if (!handled) return;
    event.preventDefault();
    event.stopPropagation();

    if (event.key === "ArrowDown" || event.key === "ArrowUp")
      move(event.key === "ArrowDown" ? 1 : -1);
    else if (event.key === "Escape") setPanel(false);
    else if (keys === "⌘K") setPanel((open) => !open);
    else if (action !== undefined) perform(action.id);
  };

  return (
    <figure
      aria-label="Raycast running the Polaris extension's Search Agent Sessions command"
      className="not-prose @container my-8"
    >
      <div
        onKeyDown={onKeyDown}
        className="border-hairline bg-surface-raised relative overflow-hidden rounded-[12px] border shadow-[0_16px_48px_rgb(0_0_0/0.18)]"
      >
        <div className="border-hairline flex h-12 items-center gap-3 border-b px-4">
          <input
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            placeholder="Search agent sessions"
            aria-label="Search agent sessions"
            className="text-text-strong placeholder:text-text-subtle min-w-0 flex-1 bg-transparent text-[15px] outline-none"
          />
          <span className="border-hairline text-text-default hidden h-7 shrink-0 items-center gap-1.5 rounded-[6px] border px-2.5 text-[12px] @[480px]:flex">
            All Hosts <span className="text-text-subtle">⌄</span>
          </span>
        </div>
        <div className="flex h-[344px]">
          <div
            role="listbox"
            aria-label="Agent sessions"
            className="min-w-0 flex-1 overflow-y-auto p-1.5"
          >
            {sections.length === 0 ? (
              <p className="text-text-subtle pt-16 text-center text-[13px]">
                No matching agent sessions
              </p>
            ) : null}
            {sections.map((section) => (
              <div key={section.state} className="pb-1">
                <p className="text-text-subtle px-2.5 pt-2 pb-1 text-[11.5px] font-medium">
                  {section.title}
                  <span className="text-text-subtle ml-1.5 font-normal">{section.rows.length}</span>
                </p>
                {section.rows.map((row) => (
                  <Item
                    key={row.id}
                    row={row}
                    detail={detail}
                    selected={row.id === selected?.id}
                    onSelect={() => setSelectedId(row.id)}
                  />
                ))}
              </div>
            ))}
          </div>
          {detail && selected !== undefined ? <Detail row={selected} /> : null}
        </div>
        <div className="border-hairline flex h-10 items-center gap-2 border-t pr-1.5 pl-3">
          <PolarisMark />
          <span
            aria-live="polite"
            className="text-text-default min-w-0 flex-1 truncate text-[12.5px]"
          >
            {toast === "" ? "Search Agent Sessions" : toast}
          </span>
          <button
            type="button"
            onClick={() => perform("open")}
            className="text-text-strong hover:bg-fill-hover hidden h-7 items-center gap-1.5 rounded-[6px] px-2 text-[12.5px] @[420px]:flex"
          >
            Open in Polaris <Keys keys="↵" />
          </button>
          <span className="bg-hairline hidden h-4 w-px @[420px]:block" />
          <button
            type="button"
            aria-expanded={panel}
            onClick={() => setPanel((open) => !open)}
            className="text-text-default hover:bg-fill-hover flex h-7 items-center gap-1.5 rounded-[6px] px-2 text-[12.5px]"
          >
            Actions <Keys keys="⌘K" />
          </button>
        </div>
        {panel ? <Panel sections={actions} onRun={perform} /> : null}
      </div>
      <figcaption className="text-caption text-text-subtle mt-2.5 px-1">
        Click in the search field, then try ↑ ↓, ⌘K and ⌘⇧A, or type a host or workspace.
      </figcaption>
    </figure>
  );
}
