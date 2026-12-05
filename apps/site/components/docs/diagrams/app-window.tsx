"use client";

/**
 * The whole Desktop App window (app/Shell.tsx): the title bar, the workspace bar, the sidebar and
 * the session panel with its header, conversation and composer. Below 700px only the session panel shows.
 */
import {
  Celestial,
  cn,
  Composer,
  type Harness,
  harnessHue,
  HarnessPicker,
  harnessTextVar,
  Kbd,
  PlusIcon,
  SearchIcon,
  SegmentedControl,
  Wordmark,
} from "@polaris/ui";
import type { ReactNode } from "react";
import { AppSidebar, type WindowSession } from "./app-sidebar";
import { TrafficLights } from "./app-transcript";
import { CLAUDE_TILE_WASH } from "./instrument";

export type { WindowSession } from "./app-sidebar";

const MODES = ["Orchestrate", "Review", "Edit", "Data", "Traces", "Requests"] as const;

function TitleBar() {
  return (
    <div className="flex h-13 shrink-0 items-center gap-5 px-4">
      <TrafficLights />
      <Wordmark className="hidden @[420px]:inline-flex" />
      <div className="pointer-events-none hidden @[900px]:flex">
        <SegmentedControl
          aria-label="Mode"
          pill
          options={MODES.map((mode) => ({ value: mode, label: mode }))}
          value="Orchestrate"
          onValueChange={() => undefined}
        />
      </div>
      <span className="flex-1" />
      <span className="bg-panel text-body text-text-subtle hidden h-[34px] w-[220px] shrink-0 items-center gap-2.5 rounded-full pr-1.5 pl-3.5 @[620px]:flex">
        <SearchIcon size={14} />
        <span className="flex-1 truncate">Jump to a session</span>
        <Kbd>K</Kbd>
      </span>
      <span className="bg-starlight flex h-[34px] shrink-0 items-center gap-2 rounded-full pr-4 pl-[13px] text-[13px] font-medium text-[light-dark(#ffffff,#0d1830)]">
        <PlusIcon size={14} />
        New session
      </span>
    </div>
  );
}

function WorkspaceBar({
  host,
  workspaces,
  current,
}: {
  readonly host: string;
  readonly workspaces: readonly string[];
  readonly current: string;
}) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-1 overflow-hidden px-4 pb-1">
      <span className="text-label text-text-subtle shrink-0 pr-2">{host}</span>
      {workspaces.map((name) => (
        <span
          key={name}
          className={cn(
            "text-label flex h-[30px] shrink-0 items-center rounded-full px-3",
            name === current ? "bg-raised text-text-strong" : "text-text-default"
          )}
        >
          {name}
        </span>
      ))}
    </div>
  );
}

export type SessionHeading = {
  readonly title: string;
  readonly harness: Harness;
  readonly state: string;
  readonly branch: string;
};

function SessionHeader({ session }: { readonly session: SessionHeading }) {
  return (
    <div className="gap-row-x flex shrink-0 items-center px-3 pt-3 pb-2 @[480px]:px-5">
      <Celestial body="ringed" harness={session.harness} size={24} />
      <div className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="text-heading text-text-strong truncate leading-[21px] tracking-[-0.01em]">
          {session.title}
        </span>
        <span className="text-body flex min-w-0 items-center gap-1.5 whitespace-nowrap">
          <span className="shrink-0 font-medium" style={{ color: harnessTextVar(session.harness) }}>
            {harnessHue(session.harness).name}
          </span>
          <span className="text-text-subtle" aria-hidden="true">
            ·
          </span>
          <span className="text-text-subtle shrink-0">{session.state}</span>
          <span className="text-text-subtle hidden @[480px]:inline" aria-hidden="true">
            ·
          </span>
          <span className="text-code-inline text-text-subtle hidden min-w-0 truncate font-mono @[480px]:inline">
            {session.branch}
          </span>
        </span>
      </div>
    </div>
  );
}

export type AppWindowProps = {
  /** The figure's accessible name. */
  readonly label: string;
  readonly host: string;
  readonly workspace: string;
  readonly workspaces: readonly string[];
  readonly sessions: readonly WindowSession[];
  readonly selected: string;
  readonly onSelect?: ((id: string) => void) | undefined;
  readonly session: SessionHeading;
  /** The conversation's rows. */
  readonly children: ReactNode;
  /** A layer over the whole window, such as an expanded visualization. */
  readonly overlay?: ReactNode;
  readonly caption?: ReactNode;
};

export function AppWindow({
  label,
  host,
  workspace,
  workspaces,
  sessions,
  selected,
  onSelect,
  session,
  children,
  overlay,
  caption,
}: AppWindowProps) {
  return (
    <figure aria-label={label} className={cn("not-prose @container my-8", CLAUDE_TILE_WASH)}>
      <div className="bg-ground border-hairline relative isolate flex min-h-[560px] flex-col overflow-hidden rounded-[12px] border shadow-[0_16px_48px_rgb(0_0_0/0.18)]">
        <TitleBar />
        <WorkspaceBar host={host} workspaces={workspaces} current={workspace} />
        <div className="flex min-h-0 flex-1 gap-2 pr-2 pb-2 pl-2 @[700px]:pl-0">
          <AppSidebar
            workspace={workspace}
            host={host}
            sessions={sessions}
            selected={selected}
            onSelect={onSelect}
          />
          <section className="bg-panel shadow-panel flex min-w-0 flex-1 flex-col overflow-clip rounded-[18px]">
            <SessionHeader session={session} />
            <div className="flex flex-1 flex-col gap-4 px-3 pt-2 pb-4 @[480px]:px-5">
              {children}
            </div>
            <div className="px-panel pb-panel">
              <Composer
                harness={session.harness}
                model="Opus 5.5"
                picker={
                  <HarnessPicker harness={session.harness} model="Opus 5.5" celestial="ringed" />
                }
                sendDisabled
                input={<span className="text-body text-text-subtle py-px">Ask for a change</span>}
              />
            </div>
          </section>
        </div>
        {overlay}
      </div>
      {caption === undefined ? null : (
        <figcaption className="text-caption text-text-subtle mt-2.5 px-1">{caption}</figcaption>
      )}
    </figure>
  );
}
