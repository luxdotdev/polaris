/**
 * ↓ in an empty composer opens the session's Subagents as a live list over it (ENG-1137):
 * moving previews the highlighted one in Output over whatever it showed, ↵ keeps it as
 * Output's Subagent tab, esc puts Output back. Type to filter, 1–9 jump, ⇥ follow mode.
 */
import { cn, type Harness } from "@polaris/ui";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { highlighted, navKey, navRows, openNav, type SubagentNav } from "../model/subagentNav.ts";
import type { RosterRow, SubagentRoster } from "../model/subagents.ts";
import { openForPreview, outputMemory, restoreOutput, type OutputMemory } from "../output/open.ts";
import { previewSubagent, showSubagent } from "../state.ts";
import { RosterKicker, SubagentRowBody } from "./subagentRow.tsx";

export interface SubagentPicker {
  /** ↓ in the empty prompt: opens the list; false when there are no Subagents to list. */
  readonly open: () => boolean;
  /** The list, drawn over the composer while it's open. */
  readonly view: ReactNode;
  /** Changes when the list closes, so the prompt takes focus back. */
  readonly focusKey: number | undefined;
}

interface Opened {
  /** The session it opened over: another session's composer never shows it. */
  readonly key: string;
  readonly nav: SubagentNav;
  /** Output as it was before the preview, put back by esc. */
  readonly was: OutputMemory;
}

export const useSubagentPicker = (
  uiKey: string,
  roster: SubagentRoster,
  harness: Harness,
  /** Why the session's Host is away; null when connected. */
  away: string | null
): SubagentPicker => {
  const [kept, setOpened] = useState<Opened | null>(null);
  const [closes, setCloses] = useState(0);
  const opened = kept?.key === uiKey ? kept : null;
  const rows = roster.rows;
  const row = opened === null ? null : highlighted(opened.nav, rows);
  const previewId = row?.id ?? null;
  const live = useRef(kept);

  useEffect(() => {
    live.current = kept;
  });

  const isOpen = opened !== null;

  useEffect(() => {
    if (isOpen) previewSubagent(uiKey, previewId);
  }, [uiKey, isOpen, previewId]);

  // Leaving the session with the list open puts its Output back and closes the list.
  useEffect(
    () => () => {
      const now = live.current;

      if (now === null) return;
      previewSubagent(now.key, null);
      restoreOutput(now.key, now.was);
      live.current = null;
      setOpened(null);
    },
    [uiKey]
  );

  const close = (then: "keep" | "restore") => {
    if (opened === null) return;
    previewSubagent(uiKey, null);

    if (then === "keep" && row !== null) showSubagent(uiKey, row.id, opened.nav.follow);
    else restoreOutput(uiKey, opened.was);
    setOpened(null);
    setCloses((n) => n + 1);
  };

  const onKey = (event: KeyboardEvent) => {
    if (opened === null || event.nativeEvent.isComposing) return;
    const mod = event.metaKey || event.ctrlKey || event.altKey;
    const step = navKey(opened.nav, rows, { key: event.key, mod });

    if (step === null) return;
    event.preventDefault();
    event.stopPropagation();

    if (step.outcome === "stay") setOpened({ ...opened, nav: step.nav });
    else close(step.outcome);
  };

  return {
    open: () => {
      if (opened !== null || rows.length === 0) return false;
      const was = outputMemory(uiKey);

      openForPreview(uiKey);
      setOpened({ key: uiKey, nav: openNav(rows), was });

      return true;
    },
    view:
      opened === null ? null : (
        <SubagentList
          nav={opened.nav}
          roster={roster}
          shown={navRows(rows, opened.nav.query)}
          at={previewId}
          harness={harness}
          away={away}
          onKey={onKey}
          onPick={(id) => {
            previewSubagent(uiKey, null);
            showSubagent(uiKey, id);
            setOpened(null);
            setCloses((n) => n + 1);
          }}
          onLeave={() => close("restore")}
        />
      ),
    focusKey: closes === 0 ? undefined : closes,
  };
};

const HINTS = "↑↓ preview · ↵ keep · esc back · 1–9 jump · ⇥ follow";

const optionId = (id: string) => `subagent-option-${id}`;

const SubagentList = ({
  nav,
  roster,
  shown,
  at,
  harness,
  away,
  onKey,
  onPick,
  onLeave,
}: {
  readonly nav: SubagentNav;
  readonly roster: SubagentRoster;
  readonly shown: ReadonlyArray<RosterRow>;
  readonly at: string | null;
  readonly harness: Harness;
  readonly away: string | null;
  readonly onKey: (event: KeyboardEvent) => void;
  readonly onPick: (id: string) => void;
  readonly onLeave: () => void;
}) => {
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    list.current?.focus();
  }, []);

  useEffect(() => {
    if (at !== null) document.getElementById(optionId(at))?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const kicker = [
    "Subagents",
    `${roster.running} working`,
    roster.done > 0 ? `${roster.done} finished` : null,
    nav.follow ? "following" : null,
  ].filter((p) => p !== null);

  return (
    <div className="relative">
      <div
        ref={list}
        role="listbox"
        tabIndex={-1}
        aria-label="Subagents"
        aria-activedescendant={at === null ? undefined : optionId(at)}
        onKeyDown={onKey}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) onLeave();
        }}
        data-surface="raised"
        data-testid="subagent-picker"
        className="rounded-card border-hairline bg-raised text-text-default shadow-float absolute inset-x-0 bottom-2 z-20 flex flex-col border p-1 outline-none"
      >
        <RosterKicker parts={kicker} />
        {nav.query === "" ? null : (
          <p className="text-caption text-text-subtle px-3 pb-1" data-testid="subagent-filter">
            Filter: <span className="text-text-default">{nav.query}</span>
          </p>
        )}
        <div className="flex max-h-72 flex-col overflow-y-auto">
          {shown.map((row, n) => (
            <div
              key={row.id}
              id={optionId(row.id)}
              role="option"
              tabIndex={-1}
              aria-selected={row.id === at}
              data-testid="subagent-option"
              data-subagent={row.id}
              // The list keeps focus: a mouse press must not move it.
              onMouseDown={(event) => {
                event.preventDefault();
                onPick(row.id);
              }}
              className={cn(
                "h-row gap-row-x flex min-w-0 cursor-default items-center rounded-full px-3",
                row.id === at ? "bg-fill-selected" : "hover:bg-fill-hover"
              )}
            >
              <span className="text-caption text-text-faint tabular w-3 shrink-0 font-mono">
                {n < 9 ? n + 1 : ""}
              </span>
              <SubagentRowBody row={row} harness={harness} away={away} />
            </div>
          ))}
          {shown.length === 0 ? (
            <p className="text-caption text-text-subtle px-3 py-2">No subagents match</p>
          ) : null}
        </div>
        <p className="text-micro text-text-faint px-3 pt-1.5 pb-1 font-mono">{HINTS}</p>
      </div>
    </div>
  );
};
