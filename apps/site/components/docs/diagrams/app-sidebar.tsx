"use client";

/** The Desktop App's sidebar (shell/sidebar/Sidebar.tsx): the workspace heading, the view switch, session rows. */
import {
  cn,
  type Harness,
  Kbd,
  Row,
  SegmentedControl,
  type SessionState,
  StateIcon,
} from "@polaris/ui";
import { useState } from "react";

export type WindowSession = {
  readonly id: string;
  readonly title: string;
  readonly harness: Harness;
  readonly state: SessionState;
  readonly age: string;
};

type View = "sessions" | "needs-you";

export function AppSidebar({
  workspace,
  host,
  sessions,
  selected,
  onSelect,
}: {
  readonly workspace: string;
  readonly host: string;
  readonly sessions: readonly WindowSession[];
  readonly selected: string;
  readonly onSelect?: ((id: string) => void) | undefined;
}) {
  const [view, setView] = useState<View>("sessions");
  const waiting = sessions.filter((session) => session.state === "needs-you");
  const shown = view === "sessions" ? sessions : waiting;

  return (
    <aside
      aria-label="Sessions"
      className="hidden w-[248px] shrink-0 flex-col pt-2 pr-1 pl-2 @[700px]:flex"
    >
      <div className="px-panel pt-panel flex flex-col gap-3 pb-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-heading text-text-strong truncate">{workspace}</span>
          <span className="text-caption text-text-subtle tabular truncate">
            {host} · {sessions.length} sessions
          </span>
        </div>
        <SegmentedControl<View>
          aria-label="Sidebar view"
          variant="fill"
          pill
          value={view}
          onValueChange={setView}
          options={[
            { value: "sessions", label: "Sessions" },
            {
              value: "needs-you",
              label: "Needs you",
              badge:
                waiting.length > 0 ? (
                  <span className="text-micro text-needs-you-text">{waiting.length}</span>
                ) : undefined,
            },
          ]}
        />
      </div>
      <ul className="flex flex-1 flex-col gap-0.5 px-2 pt-2">
        {shown.map((session) => {
          const current = session.id === selected;

          return (
            <li key={session.id}>
              <Row
                role={onSelect === undefined ? undefined : "button"}
                tabIndex={onSelect === undefined ? undefined : 0}
                onClick={() => onSelect?.(session.id)}
                selected={current}
                className={cn(current && "border-hairline bg-row-selected hover:bg-row-selected")}
                tone={session.state === "needs-you" ? "needs-you" : "default"}
                leading={
                  <span className="flex size-4 items-center justify-center">
                    <StateIcon state={session.state} harness={session.harness} size={14} />
                  </span>
                }
                title={session.title}
                meta={session.age}
              />
            </li>
          );
        })}
        {shown.length === 0 ? (
          <li className="text-caption text-text-subtle px-2 pt-1">Nothing waiting</li>
        ) : null}
      </ul>
      <div className="pl-panel flex h-12 shrink-0 items-center gap-2 pr-2">
        <Kbd>K</Kbd>
        <span className="text-caption text-text-subtle">Jump</span>
      </div>
    </aside>
  );
}
