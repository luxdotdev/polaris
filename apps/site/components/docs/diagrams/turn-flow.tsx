"use client";

import { Button, cn, Kicker, type SessionState, StateIcon } from "@polaris/ui";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { InstrumentFigure, TickMeter, WellBody } from "./instrument";

type LogRow = { readonly seq: number; readonly name: string; readonly detail: string };

/** The daemon's log for one agent session on devbox, turn 3's end then turn 4. */
const LOG: readonly LogRow[] = [
  { seq: 1038, name: "TurnEnded", detail: "turn 3 · completed" },
  { seq: 1039, name: "SessionStateChanged", detail: "idle" },
  { seq: 1040, name: "TurnStarted", detail: "turn 4 · “Fix the flaky login test”" },
  { seq: 1041, name: "SessionStateChanged", detail: "working" },
  { seq: 1042, name: "TurnItemCompleted", detail: "command · bun test auth" },
  { seq: 1043, name: "TurnItemCompleted", detail: "file change · src/auth.test.ts" },
  { seq: 1044, name: "TurnItemCompleted", detail: "command · bun test auth" },
  { seq: 1045, name: "TurnItemCompleted", detail: "message · “The test waited on a real timer…”" },
  { seq: 1046, name: "TurnEnded", detail: "turn 4 · completed" },
  { seq: 1047, name: "SessionStateChanged", detail: "idle" },
];

const FIRST_SEQ = 1038;

/** Rows the log well shows at once; older ones fold into a count. */
const WINDOW = 5;

/** Which link carries something in a step, and which way. */
type Hop = "send" | "answer" | "report" | "fan-out" | "replay" | null;

type Step = {
  readonly name: string;
  readonly title: string;
  readonly text: string;
  readonly hop: Hop;
  /** How many LOG rows exist by the end of the step. */
  readonly logged: number;
  /** Rows to mark: new in this step, or replayed. */
  readonly marked: readonly number[];
  readonly mark: "new" | "replayed";
  readonly delta: boolean;
  readonly desktop: { readonly seen: number; readonly link: "connected" | "reconnecting" };
  readonly phone: number;
  readonly state: SessionState;
};

const steps: readonly Step[] = [
  {
    name: "Send",
    title: "You send a message",
    text: "You type a prompt in the Desktop App. The app sends it as a command to the daemon on devbox, the host where this agent session runs.",
    hop: "send",
    logged: 2,
    marked: [],
    mark: "new",
    delta: false,
    desktop: { seen: 1039, link: "connected" },
    phone: 1039,
    state: "idle",
  },
  {
    name: "Commit",
    title: "The daemon commits the turn",
    text: "The daemon checks the command against the session's state. It writes the new turn to its event log in one transaction, and each event gets the next sequence number. Only then does it answer the app.",
    hop: "answer",
    logged: 4,
    marked: [1040, 1041],
    mark: "new",
    delta: false,
    desktop: { seen: 1039, link: "connected" },
    phone: 1039,
    state: "working",
  },
  {
    name: "Run",
    title: "The harness works and reports",
    text: "The daemon hands the turn to Claude Code. Text the agent is still writing goes out live and is never logged. Each finished item, such as a command, an edit or a message, is logged with its own sequence number.",
    hop: "report",
    logged: 6,
    marked: [1042, 1043],
    mark: "new",
    delta: true,
    desktop: { seen: 1039, link: "connected" },
    phone: 1039,
    state: "working",
  },
  {
    name: "Stream",
    title: "Every client gets the same events",
    text: "Each connected client follows the session's stream: the Desktop App over SSH, the Mobile App through the relay. Both get the same events in the same order, and each remembers the last sequence number it saw.",
    hop: "fan-out",
    logged: 6,
    marked: [],
    mark: "new",
    delta: false,
    desktop: { seen: 1043, link: "connected" },
    phone: 1043,
    state: "working",
  },
  {
    name: "Drop",
    title: "The laptop loses the network",
    text: "The agent runs on devbox, not in the app, so it keeps working. It finishes the turn, and the daemon logs every event as before. The Mobile App is still connected and sees them live.",
    hop: null,
    logged: 10,
    marked: [1044, 1045, 1046, 1047],
    mark: "new",
    delta: false,
    desktop: { seen: 1043, link: "reconnecting" },
    phone: 1047,
    state: "idle",
  },
  {
    name: "Resume",
    title: "The app resumes where it stopped",
    text: "The Desktop App reconnects and asks for every event after #1043. The daemon replays #1044 to #1047 from its log, then sends new events live. Nothing is missed and nothing arrives twice. If you quit the app instead, it starts from a fresh snapshot of the session.",
    hop: "replay",
    logged: 10,
    marked: [1044, 1045, 1046, 1047],
    mark: "replayed",
    delta: false,
    desktop: { seen: 1047, link: "connected" },
    phone: 1047,
    state: "idle",
  },
];

/** What runs over the client link in each step, read top to bottom. */
const CLIENT_LINK: Readonly<Record<Exclude<Hop, null | "report">, string>> = {
  send: "↓ your message, as a command",
  answer: "↑ answer: committed",
  "fan-out": "↑ the same events, in order",
  replay: "↑ every event after #1043, then live",
};

/** The link between two stations: a mono line, lit when the step's hop runs over it. */
function Link({ lit, label }: { readonly lit: boolean; readonly label: string }) {
  return (
    <div className="flex items-center gap-2 py-0.5 pl-[22px]" aria-hidden={!lit}>
      <span className={cn("h-4 w-px", lit ? "bg-text-strong" : "bg-hairline")} />
      <span
        className={cn(
          "font-mono text-[11px] leading-4 transition-colors duration-200",
          lit ? "text-text-strong" : "text-text-subtle"
        )}
      >
        {label}
      </span>
    </div>
  );
}

function Station({
  name,
  facts,
  on,
  mark,
}: {
  readonly name: string;
  readonly facts: readonly string[];
  readonly on: boolean;
  readonly mark: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-[8px] px-2 py-1.5 transition-colors duration-200",
        on && "bg-fill-selected"
      )}
    >
      <span className="flex size-[18px] shrink-0 items-center justify-center">{mark}</span>
      <span className="text-label text-text-strong">{name}</span>
      <Kicker className="ml-auto" parts={facts} />
    </div>
  );
}

const CLIENT_HOPS: readonly Hop[] = ["send", "answer", "fan-out", "replay"];

/** Clients, the daemon and the harness, top to bottom, with the step's hop lit. */
function Stations({ step }: { readonly step: Step }) {
  const clientSide = CLIENT_HOPS.includes(step.hop);
  const working = step.state === "working";
  const dot = <span className="bg-text-subtle size-1.5 rounded-full" />;

  return (
    <div className="flex flex-col p-2">
      <Station
        name="Desktop App"
        facts={[step.desktop.link, `seen #${step.desktop.seen}`]}
        on={clientSide}
        mark={dot}
      />
      <Station
        name="Mobile App"
        facts={["connected", `seen #${step.phone}`]}
        on={step.hop === "fan-out"}
        mark={dot}
      />
      <Link
        lit={clientSide}
        label={
          step.hop === null || step.hop === "report"
            ? "↕ commands and events"
            : CLIENT_LINK[step.hop]
        }
      />
      <Station
        name="Daemon"
        facts={["devbox", `log #${LOG[step.logged - 1]?.seq ?? 0}`]}
        on={step.hop !== null && step.hop !== "send"}
        mark={dot}
      />
      <Link
        lit={step.hop === "report"}
        label={step.hop === "report" ? "↑ finished items, and live text" : "↕ turns and items"}
      />
      <Station
        name="Claude Code"
        facts={[working ? "turn 4" : "waiting"]}
        on={step.hop === "report"}
        mark={<StateIcon state={working ? "working" : "idle"} harness="claude" size={14} />}
      />
    </div>
  );
}

function LogRowView({
  row,
  marked,
  mark,
}: {
  readonly row: LogRow;
  readonly marked: boolean;
  readonly mark: Step["mark"];
}) {
  return (
    <li
      className={cn(
        "grid grid-cols-[3.25rem_minmax(0,1fr)] gap-x-2 rounded-[8px] px-2 py-1.5 transition-colors duration-200",
        marked && "bg-fill-selected"
      )}
    >
      <span
        className={cn(
          "tabular font-mono text-[12px] leading-[18px]",
          marked ? "text-text-strong" : "text-text-subtle"
        )}
      >
        #{row.seq}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2">
          <span
            className={cn(
              "font-mono text-[12px] leading-[18px]",
              marked ? "text-text-strong" : "text-text-default"
            )}
          >
            {row.name}
          </span>
          {marked && mark === "replayed" ? <Kicker className="shrink-0">replayed</Kicker> : null}
        </span>
        <span className="text-caption text-text-subtle">{row.detail}</span>
      </span>
    </li>
  );
}

/** The daemon's event log: the last rows, and live text that never enters it. */
function EventLog({ step }: { readonly step: Step }) {
  const shown = LOG.slice(Math.max(0, step.logged - WINDOW), step.logged);
  const earlier = step.logged - shown.length;

  return (
    <div className="flex flex-col gap-1 p-2">
      <div className="flex items-center justify-between gap-2 px-2 pt-1">
        <Kicker parts={["event log", "devbox"]} />
        <span className="text-caption text-text-subtle">{`${FIRST_SEQ - 1 + earlier} earlier events`}</span>
      </div>
      <ul className="flex min-h-[17rem] flex-col">
        {shown.map((row) => (
          <LogRowView
            key={row.seq}
            row={row}
            marked={step.marked.includes(row.seq)}
            mark={step.mark}
          />
        ))}
        {step.delta ? (
          <li className="border-hairline mt-1 grid grid-cols-[3.25rem_minmax(0,1fr)] gap-x-2 rounded-[8px] border border-dashed px-2 py-1.5">
            <span className="text-text-subtle font-mono text-[12px] leading-[18px]">live</span>
            <span className="flex min-w-0 flex-col">
              <span className="text-text-default font-mono text-[12px] leading-[18px]">Delta</span>
              <span className="text-caption text-text-subtle">
                text still being written · sent live, not logged
              </span>
            </span>
          </li>
        ) : null}
      </ul>
    </div>
  );
}

/** One turn from your message to every client, and a client resuming after a drop. ← → step. */
export function TurnFlow() {
  const [index, setIndex] = useState(0);
  // SAFETY: go() clamps index to the steps' range.
  const step = steps[index] as Step;
  const last = steps.length - 1;
  const go = (next: number) => setIndex(Math.max(0, Math.min(last, next)));

  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "ArrowRight") go(index + 1);

    if (event.key === "ArrowLeft") go(index - 1);
  };

  return (
    <section
      aria-roledescription="stepper"
      aria-label="One turn, step by step. Use the left and right arrow keys to step."
      onKeyDown={onKey}
    >
      <InstrumentFigure
        label="How a turn travels from a client to the daemon, the harness and back"
        header={{
          mark: <StateIcon state={step.state} harness="claude" />,
          title: "Fix the flaky login test",
          state: step.state,
        }}
        wells={[
          <div key="flow" className="divide-hairline divide-y">
            <Stations step={step} />
            <EventLog step={step} />
          </div>,
          <WellBody key="text">
            <div className="flex items-center justify-between gap-3">
              <Kicker parts={[`step ${index + 1} of ${steps.length}`, step.name]} />
              <span className="text-caption text-text-subtle hidden md:inline">← → to step</span>
            </div>
            <TickMeter
              count={steps.length}
              filled={index + 1}
              label="Steps"
              names={steps.map((s) => s.name)}
              onPick={go}
            />
            <div aria-live="polite" className="flex flex-col gap-1 pt-1">
              <p className="text-label text-text-strong">{step.title}</p>
              <p className="text-body text-text-default">{step.text}</p>
            </div>
          </WellBody>,
        ]}
        footer={{
          status: `log at #${LOG[step.logged - 1]?.seq ?? 0} · desktop ${step.desktop.link}`,
          action: (
            <span className="flex gap-1.5">
              <Button
                size="sm"
                variant="ghost"
                disabled={index === 0}
                onClick={() => go(index - 1)}
              >
                Back
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => go(index === last ? 0 : index + 1)}
              >
                {index === last ? "Start again" : "Next step"}
              </Button>
            </span>
          ),
        }}
      />
    </section>
  );
}
