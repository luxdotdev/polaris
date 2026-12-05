"use client";

import {
  Button,
  DisclosureChevron,
  type Harness,
  Kbd,
  NeedsYouCard,
  Row,
  SectionHeader,
  SegmentedControl,
  type SessionState,
  StateIcon,
} from "@polaris/ui";
import { useState } from "react";
import { InstrumentFigure } from "./instrument";

type Phase = "calm" | "asking" | "approved" | "denied";

type View = "sessions" | "needs-you";

type Session = {
  readonly id: string;
  readonly title: string;
  readonly harness: Harness;
  readonly state: SessionState;
  /** Minutes since the session was created; the sidebar shows it as its age. */
  readonly minutes: number;
};

/** The session that asks for approval. */
const ASKER = "queue";

const WORKSPACES: readonly { readonly name: string; readonly sessions: readonly Session[] }[] = [
  {
    name: "api",
    sessions: [
      {
        id: "billing",
        title: "Migrate billing tables",
        harness: "claude",
        state: "working",
        minutes: 4,
      },
      {
        id: ASKER,
        title: "Bump the queue client",
        harness: "codex",
        state: "working",
        minutes: 25,
      },
      {
        id: "notes",
        title: "Draft the release notes",
        harness: "claude",
        state: "idle",
        minutes: 130,
      },
    ],
  },
  {
    name: "web",
    sessions: [
      {
        id: "login",
        title: "Fix the flaky login",
        harness: "claude",
        state: "working",
        minutes: 11,
      },
      {
        id: "copy",
        title: "Tidy the settings copy",
        harness: "codex",
        state: "dormant",
        minutes: 1500,
      },
    ],
  },
];

const age = (minutes: number) => {
  if (minutes < 60) return `${minutes}m`;

  return minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
};

/** The sidebar's order in a workspace group: needs you first, then newest first. */
const ordered = (sessions: readonly Session[]) =>
  [...sessions].sort(
    (a, b) =>
      Number(b.state === "needs-you") - Number(a.state === "needs-you") || a.minutes - b.minutes
  );

const withPhase = (session: Session, phase: Phase): Session =>
  session.id === ASKER && phase === "asking" ? { ...session, state: "needs-you" } : session;

const COMMAND = "bun add bullmq@5.34";

const EXPLAIN: Readonly<Record<Phase, string>> = {
  calm: "Agent sessions on devbox, grouped by workspace. In each group, sessions that need you come first, then the newest. Only the Working glyphs move.",
  asking:
    "The Codex agent wants to run a command, so its session goes to Needs You. It takes the hand glyph, the only colour in the list, and moves to the top of its group. The Needs you tab counts it. In the app, hover the row to answer from its card.",
  approved:
    "You approved, so the agent runs the command. The session goes back to Working and back to its place by age.",
  denied:
    "You denied, so the agent does not run the command and carries on with its turn. The session goes back to Working and back to its place by age.",
};

function Group({
  name,
  sessions,
}: {
  readonly name: string;
  readonly sessions: readonly Session[];
}) {
  return (
    <div className="flex flex-col pt-2">
      <div className="h-tree-row text-caption flex items-center gap-1.5 px-2">
        <DisclosureChevron open className="text-text-subtle" />
        <span className="text-text-subtle flex-1 truncate font-medium">{name}</span>
        <span className="text-text-subtle tabular">{sessions.length}</span>
      </div>
      <ul className="flex flex-col">
        {sessions.map((session) => (
          <li key={session.id} className="transition-transform duration-200">
            <Row
              tone={session.state === "needs-you" ? "needs-you" : "default"}
              leading={
                <span className="flex size-4 items-center justify-center">
                  <StateIcon state={session.state} harness={session.harness} size={14} />
                </span>
              }
              title={session.title}
              meta={age(session.minutes)}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

type Answer = (decision: "approved" | "denied") => void;

function Approval({ onAnswer }: { readonly onAnswer: Answer }) {
  return (
    <NeedsYouCard
      harness="codex"
      title="Bump the queue client"
      where="devbox · api · 25m"
      approval={{
        command: COMMAND,
        onApprove: () => onAnswer("approved"),
        onDeny: () => onAnswer("denied"),
      }}
    />
  );
}

function Inbox({ phase, onAnswer }: { readonly phase: Phase; readonly onAnswer: Answer }) {
  if (phase !== "asking")
    return <p className="text-caption text-text-subtle px-2 pt-3">Nothing waiting</p>;

  return (
    <div className="pt-2">
      <Approval onAnswer={onAnswer} />
    </div>
  );
}

/** The machine bar's sidebar on one host; one agent asks for approval, and you answer it. */
export function SidebarAttention() {
  const [phase, setPhase] = useState<Phase>("calm");
  const [view, setView] = useState<View>("sessions");
  const waiting = phase === "asking" ? 1 : 0;
  const working = waiting === 1 ? 2 : 3;

  const answer: Answer = (decision) => {
    setPhase(decision);
    setView("sessions");
  };

  return (
    <InstrumentFigure
      label="The sidebar: an agent session that needs you sorts to the top of its workspace"
      header={{
        title: "Sidebar",
        state: `devbox · ${waiting === 1 ? "1 needs you" : "nothing waiting"}`,
      }}
      wells={[
        <div key="sidebar" className="@container">
          <div className="grid grid-cols-[minmax(0,1fr)] @[34rem]:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]">
            <div className="border-hairline flex flex-col border-b px-2 pt-3 pb-1 @[34rem]:border-r @[34rem]:border-b-0">
              <div className="flex flex-col gap-3 px-2 pb-1">
                <div className="flex flex-col gap-0.5">
                  <span className="text-heading text-text-strong">devbox</span>
                  <span className="text-caption text-text-subtle tabular">5 sessions</span>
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
                        waiting > 0 ? (
                          <span className="text-micro text-needs-you-text">{waiting}</span>
                        ) : undefined,
                    },
                  ]}
                />
              </div>
              {view === "sessions" ? (
                WORKSPACES.map((w) => (
                  <Group
                    key={w.name}
                    name={w.name}
                    sessions={ordered(w.sessions.map((s) => withPhase(s, phase)))}
                  />
                ))
              ) : (
                <>
                  <SectionHeader>Inbox</SectionHeader>
                  <Inbox phase={phase} onAnswer={answer} />
                </>
              )}
              <div className="flex h-10 items-center gap-2 px-2 pt-2">
                <Kbd>K</Kbd>
                <span className="text-caption text-text-subtle">Jump</span>
                <span className="flex-1" />
                <span className="text-caption text-text-subtle">2 workspaces</span>
              </div>
            </div>
            <div className="flex flex-col gap-3 px-3 py-3.5 @[34rem]:px-4">
              <p aria-live="polite" className="text-body text-text-default">
                {EXPLAIN[phase]}
              </p>
              {phase === "asking" && view === "sessions" ? <Approval onAnswer={answer} /> : null}
            </div>
          </div>
        </div>,
      ]}
      footer={{
        status: `${waiting === 1 ? "1 needs you" : "nothing waiting"} · ${working} working`,
        action:
          phase === "asking" ? undefined : (
            <Button size="sm" variant="primary" onClick={() => setPhase("asking")}>
              Agent asks for approval
            </Button>
          ),
      }}
    />
  );
}
