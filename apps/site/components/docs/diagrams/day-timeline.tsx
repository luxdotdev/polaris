"use client";

import { cn, type Harness, Kicker, type SessionState, StateIcon } from "@polaris/ui";
import { InstrumentFigure, StepButtons, TickMeter, useStepper, WellBody } from "./instrument";

type RowId = "login" | "billing" | "queue" | "lead";

type RowView = { readonly state: SessionState; readonly line: string };

type Moment = {
  readonly time: string;
  readonly name: string;
  readonly title: string;
  readonly text: string;
  /** The row the moment is about. */
  readonly focus: RowId;
  readonly rows: Readonly<Record<RowId, RowView>>;
};

const sessions: readonly {
  readonly id: RowId;
  readonly title: string;
  readonly harness: Harness;
  readonly host: string;
}[] = [
  { id: "login", title: "Fix the flaky login", harness: "claude", host: "laptop" },
  { id: "billing", title: "Migrate billing tables", harness: "codex", host: "devbox" },
  { id: "queue", title: "Bump the queue client", harness: "claude", host: "devbox" },
  { id: "lead", title: "Add billing settings", harness: "claude", host: "devbox" },
];

const dormant: RowView = { state: "dormant", line: "saved, not running" };

const moments: readonly Moment[] = [
  {
    time: "09:10",
    name: "Prompts",
    title: "Three prompts before coffee",
    text: "You start one agent session on your Mac and two on devbox. Each one works in its own workspace while you read the morning's messages.",
    focus: "login",
    rows: {
      login: { state: "working", line: "reading the auth tests" },
      billing: { state: "working", line: "writing the migration" },
      queue: { state: "starting", line: "starting the harness" },
      lead: dormant,
    },
  },
  {
    time: "09:40",
    name: "Steer",
    title: "You steer a running turn",
    text: "The login agent reaches for a retry loop. You type a correction and press ↵. It reads your message mid-turn and changes course.",
    focus: "login",
    rows: {
      login: { state: "working", line: "steered · checking the cookie expiry" },
      billing: { state: "working", line: "running the migration tests" },
      queue: { state: "working", line: "updating call sites" },
      lead: dormant,
    },
  },
  {
    time: "12:30",
    name: "Approval",
    title: "An approval reaches your phone",
    text: "You are at lunch. The billing agent wants to run a command on the staging database. Your phone shows the request, and you approve it after Face ID.",
    focus: "billing",
    rows: {
      login: { state: "idle", line: "turn finished · 4 files changed" },
      billing: { state: "needs-you", line: "asks to run psql on staging" },
      queue: { state: "idle", line: "waiting on 2 subagents" },
      lead: dormant,
    },
  },
  {
    time: "14:00",
    name: "Constellation",
    title: "A bigger change splits into tasks",
    text: "The billing settings change touches the schema, the API and the UI. You ask an agent session to lead a constellation. Its workers run in parallel and never crowd your sidebar.",
    focus: "lead",
    rows: {
      login: { state: "idle", line: "ready for review" },
      billing: { state: "working", line: "approved · migration applied" },
      queue: { state: "idle", line: "turn finished" },
      lead: { state: "working", line: "lead · 3 workers" },
    },
  },
  {
    time: "16:30",
    name: "Review",
    title: "You review before anything lands",
    text: "You open the login fix in Review. The riskiest lines come first. You read them, accept, and Polaris opens the pull request.",
    focus: "login",
    rows: {
      login: { state: "archived", line: "accepted · pull request opened" },
      billing: { state: "idle", line: "ready for review" },
      queue: { state: "idle", line: "turn finished" },
      lead: { state: "needs-you", line: "hands a claim up to you" },
    },
  },
  {
    time: "18:30",
    name: "Lid closed",
    title: "You close the lid, devbox keeps going",
    text: "Your Mac sleeps. The agents on devbox keep working. The queue agent hit a usage limit, so it continues by itself when the limit resets.",
    focus: "lead",
    rows: {
      login: { state: "archived", line: "accepted" },
      billing: { state: "idle", line: "ready for review" },
      queue: { state: "limited", line: "resumes at reset · 21:00" },
      lead: { state: "working", line: "lead · 2 workers · gate next" },
    },
  },
];

function Rows({ moment }: { readonly moment: Moment }) {
  return (
    <ul className="flex flex-col p-2">
      {sessions.map((session) => {
        const view = moment.rows[session.id];
        const on = moment.focus === session.id;

        return (
          <li
            key={session.id}
            className={cn(
              "flex min-h-12 items-center gap-3 rounded-[8px] px-3 transition-colors duration-200",
              on && "bg-fill-selected"
            )}
          >
            <StateIcon state={view.state} harness={session.harness} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span
                className={cn(
                  "text-body truncate",
                  on ? "text-text-strong font-medium" : "text-text-default"
                )}
              >
                {session.title}
              </span>
              <span className="text-caption text-text-subtle truncate">{view.line}</span>
            </span>
            <span className="text-text-subtle shrink-0 font-mono text-[11px] leading-[14px]">
              {session.host}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** One day with four agent sessions on two hosts, stepped by the clock. ← and → step it. */
export function DayTimeline() {
  const { index, last, go, onKeyDown } = useStepper(moments.length);
  // SAFETY: useStepper clamps index to the moments' range.
  const moment = moments[index] as Moment;
  const states = Object.values(moment.rows).map((row) => row.state);
  const needs = states.filter((state) => state === "needs-you").length;
  const working = states.filter((state) => state === "working").length;

  return (
    <section
      aria-roledescription="stepper"
      aria-label="A day with Polaris. Use the left and right arrow keys to step."
      onKeyDown={onKeyDown}
    >
      <InstrumentFigure
        label="A day of agent sessions on a laptop and a remote host"
        header={{ title: "Your day", state: moment.time }}
        wells={[
          <Rows key="rows" moment={moment} />,
          <WellBody key="text">
            <div className="flex items-center justify-between gap-3">
              <Kicker parts={[moment.time, moment.name]} />
              <span className="text-caption text-text-subtle hidden md:inline">← → to step</span>
            </div>
            <TickMeter
              count={moments.length}
              filled={index + 1}
              label="Times of day"
              names={moments.map((m) => `${m.time} ${m.name}`)}
              onPick={go}
            />
            <div aria-live="polite" className="flex flex-col gap-1 pt-1">
              <p className="text-label text-text-strong">{moment.title}</p>
              <p className="text-body text-text-default">{moment.text}</p>
            </div>
          </WellBody>,
        ]}
        footer={{
          status: `${needs} need you · ${working} working`,
          action: <StepButtons index={index} last={last} go={go} />,
        }}
      />
    </section>
  );
}
