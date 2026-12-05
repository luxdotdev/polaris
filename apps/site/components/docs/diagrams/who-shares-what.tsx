"use client";

import {
  cn,
  CursorIcon,
  GlobeIcon,
  Kicker,
  MobileIcon,
  SegmentedControl,
  TerminalIcon,
} from "@polaris/ui";
import { type ReactNode, useState } from "react";
import { InstrumentFigure, RAIL_LINE, WellBody } from "./instrument";

type Surface = "browser" | "simulator" | "terminal" | "computer";

type Level = "host" | "workspace" | "session";

type Facts = {
  readonly icon: ReactNode;
  /** What belongs to each level; null when the level holds nothing of this surface. */
  readonly levels: Readonly<Record<Level, string | null>>;
  readonly agent: string;
};

const FACTS: Record<Surface, Facts> = {
  browser: {
    icon: <GlobeIcon size={14} className="text-text-subtle" />,
    levels: {
      host: "Host addresses, such as localhost:3000, load from the host.",
      workspace: "Logins and cookies. Every agent session of the workspace shares them.",
      session: "Its own browser tabs. You, the agent and its subagents use the same tabs.",
    },
    agent:
      "Opens tabs, reads the page, clicks and types. While it does, the tab says “Claude Code is using this tab”.",
  },
  simulator: {
    icon: <MobileIcon size={14} className="text-text-subtle" />,
    levels: {
      host: "The simulators. Every agent session on the host shares them.",
      workspace: null,
      session: "Remembers which simulator it shows.",
    },
    agent: "Sees the screen, taps, swipes and types on the same device that you see.",
  },
  terminal: {
    icon: <TerminalIcon size={14} className="text-text-subtle" />,
    levels: {
      host: "The shells run here.",
      workspace: "One terminal drawer. Its shells start in the workspace.",
      session: "Open in terminal shows the agent session in its harness’s own interface.",
    },
    agent:
      "Runs its commands through its harness, on the same host, not in your drawer. Traces from both reach Traces.",
  },
  computer: {
    icon: <CursorIcon size={14} className="text-text-subtle" />,
    levels: {
      host: "Allow computer use, and the apps that you always allow on the host.",
      workspace: null,
      session: "The apps that you allow once.",
    },
    agent: "Sees the windows of the approved apps, clicks and types in them.",
  },
};

const LEVELS: readonly { readonly level: Level; readonly kicker: string }[] = [
  { level: "host", kicker: "host · devbox" },
  { level: "workspace", kicker: "workspace · web" },
  { level: "session", kicker: "agent session · Fix the sign-in page" },
];

function LevelRow({
  depth,
  kicker,
  text,
}: {
  readonly depth: number;
  readonly kicker: string;
  readonly text: string | null;
}) {
  return (
    <li
      className="flex flex-col gap-0.5 py-2 pr-1"
      style={{
        marginLeft: depth * 14,
        paddingLeft: depth === 0 ? 0 : 12,
        borderLeft: depth === 0 ? undefined : `1px solid ${RAIL_LINE}`,
      }}
    >
      <Kicker>{kicker}</Kicker>
      <span className={cn("text-body", text === null ? "text-text-subtle" : "text-text-default")}>
        {text ?? "Nothing of its own."}
      </span>
    </li>
  );
}

/** What the browser, the simulator, the terminal and computer use share, level by level. */
export function WhoSharesWhat() {
  const [surface, setSurface] = useState<Surface>("browser");
  const facts = FACTS[surface];

  return (
    <InstrumentFigure
      label="What the browser, the simulator, the terminal and computer use share on a host"
      header={{ mark: facts.icon, title: "Who shares what" }}
      wells={[
        <WellBody key="levels" className="gap-3">
          <SegmentedControl
            aria-label="Tool"
            variant="well"
            value={surface}
            onValueChange={setSurface}
            className="self-start"
            options={[
              { value: "browser", label: "Browser" },
              { value: "simulator", label: "Simulator" },
              { value: "terminal", label: "Terminal" },
              { value: "computer", label: <span className="whitespace-nowrap">Computer use</span> },
            ]}
          />
          <ul aria-live="polite" className="flex flex-col">
            {LEVELS.map(({ level, kicker }, depth) => (
              <LevelRow key={level} depth={depth} kicker={kicker} text={facts.levels[level]} />
            ))}
          </ul>
        </WellBody>,
        <WellBody key="agent">
          <Kicker>what the agent can do</Kicker>
          <p className="text-body text-text-default">{facts.agent}</p>
        </WellBody>,
      ]}
      footer={{ status: "runs on the host" }}
    />
  );
}
