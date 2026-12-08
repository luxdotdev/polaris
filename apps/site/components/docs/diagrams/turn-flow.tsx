"use client";

import { Button, cn, Kicker, type SessionState, StateIcon } from "@polaris/ui";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { InstrumentFigure, TickMeter, WellBody } from "./instrument";

type LogRow = { readonly id: number; readonly name: string; readonly detail: string };

/** The conversation saved on devbox: turn 3's end, then turn 4. */
const LOG: readonly LogRow[] = [
  { id: 1, name: "Turn 3", detail: "finished" },
  { id: 2, name: "Your message", detail: "“Fix the flaky login test”" },
  { id: 3, name: "Command", detail: "bun test auth" },
  { id: 4, name: "File change", detail: "src/auth.test.ts" },
  { id: 5, name: "Command", detail: "bun test auth" },
  { id: 6, name: "Message", detail: "“The test waited on a real timer…”" },
  { id: 7, name: "Turn 4", detail: "finished" },
];

/** Items saved before turn 3 ended, shown as a count. */
const EARLIER = 46;

/** Rows the well shows at once; older ones fold into a count. */
const WINDOW = 5;

/** Which link carries something in a step, and which way. */
type Hop = "send" | "answer" | "report" | "fan-out" | "replay" | null;

type Step = {
  readonly name: string;
  readonly title: string;
  readonly text: string;
  readonly hop: Hop;
  /** How many LOG rows are saved by the end of the step. */
  readonly logged: number;
  /** Rows to mark: new in this step, or caught up. */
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
    text: "You type a prompt in the Desktop App. The app sends it to devbox, the host where this agent session runs.",
    hop: "send",
    logged: 1,
    marked: [],
    mark: "new",
    delta: false,
    desktop: { seen: 1, link: "connected" },
    phone: 1,
    state: "idle",
  },
  {
    name: "Save",
    title: "The host saves the turn",
    text: "The daemon on devbox checks that the agent session can take the prompt, and saves the turn. Only then does it confirm the message to the app.",
    hop: "answer",
    logged: 2,
    marked: [2],
    mark: "new",
    delta: false,
    desktop: { seen: 2, link: "connected" },
    phone: 1,
    state: "working",
  },
  {
    name: "Run",
    title: "The harness works",
    text: "The daemon hands the turn to Claude Code. Text the agent is still writing shows live. Each finished item, such as a command, an edit or a message, is saved on the host.",
    hop: "report",
    logged: 4,
    marked: [3, 4],
    mark: "new",
    delta: true,
    desktop: { seen: 2, link: "connected" },
    phone: 1,
    state: "working",
  },
  {
    name: "Show",
    title: "Every app shows the same items",
    text: "The Desktop App, over SSH, and the Mobile App, through the relay, show the same items in the same order.",
    hop: "fan-out",
    logged: 4,
    marked: [],
    mark: "new",
    delta: false,
    desktop: { seen: 4, link: "connected" },
    phone: 4,
    state: "working",
  },
  {
    name: "Drop",
    title: "The laptop loses the network",
    text: "The agent runs on devbox, so it keeps working and finishes the turn. The daemon saves each item as before. The Mobile App is still connected and shows them live.",
    hop: null,
    logged: 7,
    marked: [5, 6, 7],
    mark: "new",
    delta: false,
    desktop: { seen: 4, link: "reconnecting" },
    phone: 7,
    state: "idle",
  },
  {
    name: "Catch up",
    title: "The app catches up",
    text: "The Desktop App reconnects and gets the three items it missed, then follows the session live again. Nothing is missed, and nothing shows twice. If you quit the app instead, it shows the whole session when it opens again.",
    hop: "replay",
    logged: 7,
    marked: [5, 6, 7],
    mark: "replayed",
    delta: false,
    desktop: { seen: 7, link: "connected" },
    phone: 7,
    state: "idle",
  },
];

/** What runs over the client link in each step, read top to bottom. */
const CLIENT_LINK: Readonly<Record<Exclude<Hop, null | "report">, string>> = {
  send: "↓ your message",
  answer: "↑ saved",
  "fan-out": "↑ the same items, in order",
  replay: "↑ the 3 missed items, then live",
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

/** What an app has shown, against what the host saved. */
function caughtUp(seen: number, logged: number, link: Step["desktop"]["link"]): string {
  if (seen >= logged) return "up to date";

  return link === "reconnecting" ? `${logged - seen} missed` : `${logged - seen} on the way`;
}

/** Clients, the daemon and the harness, top to bottom, with the step's hop lit. */
function Stations({ step }: { readonly step: Step }) {
  const clientSide = CLIENT_HOPS.includes(step.hop);
  const working = step.state === "working";
  const dot = <span className="bg-text-subtle size-1.5 rounded-full" />;

  return (
    <div className="flex flex-col p-2">
      <Station
        name="Desktop App"
        facts={[step.desktop.link, caughtUp(step.desktop.seen, step.logged, step.desktop.link)]}
        on={clientSide}
        mark={dot}
      />
      <Station
        name="Mobile App"
        facts={["connected", caughtUp(step.phone, step.logged, "connected")]}
        on={step.hop === "fan-out"}
        mark={dot}
      />
      <Link
        lit={clientSide}
        label={
          step.hop === null || step.hop === "report"
            ? "↕ messages and items"
            : CLIENT_LINK[step.hop]
        }
      />
      <Station
        name="Daemon"
        facts={["devbox", `${EARLIER + step.logged} items saved`]}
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
        "flex rounded-[8px] px-2 py-1.5 transition-colors duration-200",
        marked && "bg-fill-selected"
      )}
    >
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
          {marked && mark === "replayed" ? <Kicker className="shrink-0">caught up</Kicker> : null}
        </span>
        <span className="text-caption text-text-subtle">{row.detail}</span>
      </span>
    </li>
  );
}

/** The conversation saved on the host: the last rows, and text still being written. */
function SavedItems({ step }: { readonly step: Step }) {
  const shown = LOG.slice(Math.max(0, step.logged - WINDOW), step.logged);
  const earlier = step.logged - shown.length;

  return (
    <div className="flex flex-col gap-1 p-2">
      <div className="flex items-center justify-between gap-2 px-2 pt-1">
        <Kicker parts={["saved on", "devbox"]} />
        <span className="text-caption text-text-subtle">{`${EARLIER + earlier} earlier items`}</span>
      </div>
      <ul className="flex min-h-[17rem] flex-col">
        {shown.map((row) => (
          <LogRowView
            key={row.id}
            row={row}
            marked={step.marked.includes(row.id)}
            mark={step.mark}
          />
        ))}
        {step.delta ? (
          <li className="border-hairline mt-1 flex rounded-[8px] border border-dashed px-2 py-1.5">
            <span className="flex min-w-0 flex-col">
              <span className="text-text-default font-mono text-[12px] leading-[18px]">
                Writing…
              </span>
              <span className="text-caption text-text-subtle">
                shown live · saved when the message is finished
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
        label="How a turn travels from the app to the host, the harness and back"
        header={{
          mark: <StateIcon state={step.state} harness="claude" />,
          title: "Fix the flaky login test",
          state: step.state,
        }}
        wells={[
          <div key="flow" className="divide-hairline divide-y">
            <Stations step={step} />
            <SavedItems step={step} />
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
          status: `${EARLIER + step.logged} items saved · desktop ${step.desktop.link}`,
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
