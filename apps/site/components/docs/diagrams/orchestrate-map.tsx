"use client";

/**
 * Orchestrate's parts, annotated (shell/TopBar.tsx, shell/sidebar, features/session, the output
 * rail in session/output/OutputRail.tsx, features/jump): pick a part to light it and read what it does.
 */
import { Button, cn, Kbd, Kicker, type SessionState, StateIcon } from "@polaris/ui";
import { type ReactNode, useState } from "react";
import { TrafficLights } from "./app-transcript";
import { InstrumentFigure, WellBody } from "./instrument";

type Part = "top-bar" | "sidebar" | "conversation" | "output" | "jump";

const PARTS: Record<Part, { readonly name: string; readonly text: string; readonly keys: string }> =
  {
    "top-bar": {
      name: "Top bar",
      text: "With 10 or fewer workspaces, the top bar shows one chip per workspace under the name of its host, and each chip counts the agent sessions that need you. With 11 or more, it shows one tab per host instead.",
      keys: "⌃1 to ⌃0 switch",
    },
    sidebar: {
      name: "Sidebar",
      text: "Sessions lists the agent sessions of the selected workspace. Needs you is an inbox of the sessions that wait on you, on every host. Rows that need you sort first and are the only rows with a colour; only Working rows move.",
      keys: "⌥⌘↓ next session",
    },
    conversation: {
      name: "Conversation",
      text: "The turns of the selected agent session, oldest first: your message, the agent's messages, its tool calls and subagents, and file edits with their diff. The composer at the bottom sends your next message.",
      keys: "⌘L composer · ⌘F find",
    },
    output: {
      name: "Output pane",
      text: "It starts as a narrow rail: what the agent session does now, its changed files, where it runs (host, workspace and branch), and its browser and simulator. It opens by itself on a turn's first edit.",
      keys: "⌥⌘B show or hide",
    },
    jump: {
      name: "Jump menu",
      text: "With no query it lists Recent and Needs you. Type to find agent sessions, workspaces, worktrees and machines. ↵ opens the row; ⌘↵ opens an agent session in Review. Commands live in the command palette (⇧⌘P).",
      keys: "⌘K or K",
    },
  };

const ORDER: readonly Part[] = ["top-bar", "sidebar", "conversation", "output", "jump"];

function Region({
  part,
  chosen,
  onPick,
  className,
  children,
}: {
  readonly part: Part;
  readonly chosen: Part;
  readonly onPick: (part: Part) => void;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const on = part === chosen;

  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={PARTS[part].name}
      onClick={() => onPick(part)}
      className={cn(
        "flex min-w-0 cursor-default flex-col rounded-[10px] text-left outline-offset-2 transition-opacity duration-200",
        on ? "outline-starlight outline-2" : "hover:outline-hairline hover:outline-1",
        className
      )}
    >
      {children}
    </button>
  );
}

const ROWS: readonly (readonly [SessionState, string])[] = [
  ["needs-you", "Upgrade the queue client"],
  ["working", "Fix the flaky login test"],
  ["idle", "Draft the release notes"],
];

function SidebarBody() {
  return (
    <span className="flex flex-col gap-1 p-2">
      <span className="text-label text-text-strong truncate">web</span>
      <span className="text-caption bg-fill-selected text-text-default self-start rounded-full px-2">
        Sessions
      </span>
      {ROWS.map(([state, title]) => (
        <span key={title} className="flex h-6 min-w-0 items-center gap-1.5">
          <StateIcon state={state} harness="claude" size={12} />
          <span
            className={cn(
              "text-caption min-w-0 truncate",
              state === "needs-you" ? "text-needs-you-text" : "text-text-default"
            )}
          >
            {title}
          </span>
        </span>
      ))}
    </span>
  );
}

function ConversationBody() {
  return (
    <span className="flex min-h-[120px] flex-1 flex-col gap-2 p-2">
      <span className="text-caption bg-fill-selected text-text-strong self-end rounded-[10px] px-2.5 py-1">
        Fix the flaky login test
      </span>
      <span className="bg-fill-selected h-1.5 w-4/5 rounded-full" />
      <span className="bg-fill-selected h-1.5 w-3/5 rounded-full" />
      <span className="flex-1" />
      <span className="border-hairline text-caption text-text-subtle rounded-[10px] border px-2.5 py-1.5">
        Ask for a change
      </span>
    </span>
  );
}

function OutputBody() {
  return (
    <span className="flex flex-col gap-1.5 p-2">
      <span className="flex items-center justify-between gap-1">
        <span className="text-label text-text-default">Output</span>
        <span className="text-text-subtle font-mono text-[10px]">⌥⌘B</span>
      </span>
      <Kicker>Changes</Kicker>
      <span className="text-caption text-text-default">
        2 files <span className="text-diff-added-text font-mono">+14</span>
      </span>
      <Kicker>Where</Kicker>
      <span className="text-caption text-text-default truncate">This Mac · main</span>
      <Kicker>Tools</Kicker>
      <span className="text-caption text-text-default">Browser</span>
    </span>
  );
}

function JumpCard({
  chosen,
  onPick,
}: {
  readonly chosen: Part;
  readonly onPick: (part: Part) => void;
}) {
  return (
    <Region
      part="jump"
      chosen={chosen}
      onPick={onPick}
      className="bg-raised border-hairline border shadow-[0_8px_24px_rgb(0_0_0/0.18)]"
    >
      <span className="border-hairline flex items-center gap-2 border-b px-3 py-2">
        <span className="text-body text-text-subtle flex-1 truncate">
          Jump to a session or workspace
        </span>
        <span className="text-text-subtle font-mono text-[11px]">esc</span>
      </span>
      <span className="flex flex-col px-3 py-1.5">
        <Kicker>Needs you</Kicker>
        <span className="flex h-6 items-center gap-1.5">
          <StateIcon state="needs-you" harness="claude" size={12} />
          <span className="text-caption text-text-default truncate">Upgrade the queue client</span>
        </span>
      </span>
      <span className="border-hairline block border-t px-3 py-1.5">
        <Kicker>↵ Open · ⌘↵ Open in Review</Kicker>
      </span>
    </Region>
  );
}

function Window({
  chosen,
  onPick,
}: {
  readonly chosen: Part;
  readonly onPick: (part: Part) => void;
}) {
  return (
    <div className="bg-ground @container relative flex flex-col gap-2 p-2">
      <div className="flex items-center gap-2 px-1">
        <TrafficLights />
        <span className="flex-1" />
        <Region
          part="jump"
          chosen={chosen}
          onPick={onPick}
          className="bg-panel flex h-7 flex-row items-center gap-2 rounded-full px-3"
        >
          <span className="text-caption text-text-subtle hidden @[420px]:inline">
            Jump to a session
          </span>
          <Kbd>K</Kbd>
        </Region>
      </div>
      <Region
        part="top-bar"
        chosen={chosen}
        onPick={onPick}
        className="flex h-8 flex-row items-center gap-1 overflow-hidden px-2"
      >
        <span className="text-caption text-text-subtle shrink-0 pr-1">This Mac</span>
        <span className="text-caption bg-raised text-text-strong rounded-full px-2.5 py-0.5">
          web <span className="text-needs-you-text">1</span>
        </span>
        <span className="text-caption text-text-default px-2">api</span>
        <span className="text-caption text-text-default hidden px-2 @[360px]:inline">infra</span>
      </Region>
      <div className="grid grid-cols-1 gap-1.5 @[440px]:min-h-[200px] @[440px]:grid-cols-[1.1fr_1.3fr_0.9fr]">
        <Region part="sidebar" chosen={chosen} onPick={onPick}>
          <SidebarBody />
        </Region>
        <Region part="conversation" chosen={chosen} onPick={onPick} className="bg-panel">
          <ConversationBody />
        </Region>
        <Region part="output" chosen={chosen} onPick={onPick} className="bg-panel">
          <OutputBody />
        </Region>
      </div>
      {chosen === "jump" ? (
        <div className="absolute inset-x-0 top-14 flex justify-center px-3">
          <div className="w-full max-w-[340px]">
            <JumpCard chosen={chosen} onPick={onPick} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Orchestrate's window, part by part: the chosen part is lit and explained. */
export function OrchestrateMap() {
  const [chosen, setChosen] = useState<Part>("sidebar");
  const part = PARTS[chosen];

  return (
    <InstrumentFigure
      label="The parts of Orchestrate: top bar, sidebar, conversation, output pane and jump menu"
      header={{ title: "Orchestrate", state: "⌘1" }}
      wells={[
        <Window key="window" chosen={chosen} onPick={setChosen} />,
        <WellBody key="text">
          <div role="group" aria-label="Part" className="flex flex-wrap gap-1.5">
            {ORDER.map((id) => (
              <Button
                key={id}
                size="sm"
                variant={id === chosen ? "primary" : "ghost"}
                aria-pressed={id === chosen}
                onClick={() => setChosen(id)}
              >
                {PARTS[id].name}
              </Button>
            ))}
          </div>
          <div aria-live="polite" className="flex flex-col gap-1 pt-1">
            <p className="text-label text-text-strong">{part.name}</p>
            <p className="text-body text-text-default">{part.text}</p>
          </div>
        </WellBody>,
      ]}
      footer={{ status: part.keys }}
    />
  );
}
