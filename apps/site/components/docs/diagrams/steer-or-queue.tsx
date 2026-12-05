"use client";

import {
  Button,
  cn,
  Composer,
  HarnessPicker,
  Kbd,
  Kicker,
  SegmentedControl,
  StateIcon,
} from "@polaris/ui";
import { type KeyboardEvent, type ReactNode, useEffect, useState } from "react";
import { CLAUDE_TILE_WASH, InstrumentFigure, WellBody } from "./instrument";

type Mode = "steer" | "queue";

/** draft → sent; a queued message then waits until the turn ends and starts the next one. */
type Phase = "draft" | "sent" | "next";

const MESSAGE = "Use the retry helper in test/utils instead";

const WAIT_MS = 2200;

const BUBBLE =
  "rounded-card bg-fill-selected text-body text-text-strong max-w-[300px] px-3.5 py-2 break-words";

function Bubble({
  faded = false,
  caption,
}: {
  readonly faded?: boolean;
  readonly caption: ReactNode;
}) {
  return (
    <li className="flex flex-col items-end gap-1 py-1">
      <p className={cn(BUBBLE, "transition-opacity duration-200", faded && "opacity-60")}>
        {MESSAGE}
      </p>
      <span className="text-caption text-text-subtle">{caption}</span>
    </li>
  );
}

function Step({
  children,
  current = false,
}: {
  readonly children: ReactNode;
  readonly current?: boolean;
}) {
  return (
    <li className="flex min-h-6 items-center gap-2">
      <span
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          current ? "bg-text-default" : "bg-text-faint"
        )}
      />
      <span className={cn("text-body min-w-0", current ? "text-text-strong" : "text-text-subtle")}>
        {children}
      </span>
    </li>
  );
}

function TurnLine({ n, state }: { readonly n: number; readonly state: string }) {
  return (
    <li className="pt-1 pb-0.5">
      <Kicker parts={[`turn ${n}`, state]} />
    </li>
  );
}

/** The conversation: turn 4 runs; the message lands inside it, or waits and becomes turn 5. */
function Transcript({ mode, phase }: { readonly mode: Mode; readonly phase: Phase }) {
  const steered = mode === "steer" && phase === "sent";
  const queued = mode === "queue" && phase === "sent";
  const next = mode === "queue" && phase === "next";

  return (
    <WellBody>
      <ul className="flex flex-col">
        <TurnLine n={4} state={next ? "done" : "working"} />
        <Step>Read test/login.test.ts</Step>
        <Step>Ran bun test login · 1 failed</Step>
        <Step current={phase === "draft" || queued}>Adding a sleep before the second login</Step>
        {steered ? <Bubble caption="Steered this turn" /> : null}
        {steered ? <Step current>Switching to the retry helper in test/utils</Step> : null}
        {queued ? <Bubble faded caption="Queued for after this turn" /> : null}
        {next ? <TurnLine n={5} state="working" /> : null}
        {next ? <Bubble caption="Sent when turn 4 ended" /> : null}
        {next ? <Step current>Reading test/utils/retry.ts</Step> : null}
      </ul>
    </WellBody>
  );
}

function QueuedStrip() {
  return (
    <div className="pr-gap relative flex h-[42px] shrink-0 items-center gap-2 pl-[18px]">
      <svg
        width="12"
        height="12"
        viewBox="0 0 12 12"
        aria-hidden="true"
        className="text-text-subtle shrink-0"
      >
        <path
          d="M2 3h8M2 6h8M2 9h5"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      </svg>
      <span className="text-body text-text-strong shrink-0 font-medium">1 queued</span>
      <span className="text-caption text-text-subtle min-w-0 truncate">
        · sent when this turn ends
      </span>
    </div>
  );
}

/** The composer's placeholder while a turn runs that takes steers (model/intent.ts). */
const PLACEHOLDER = "Steer this turn · ⌘↵ to queue a follow-up";

const SUMMARY: Record<Mode, Record<Phase, string>> = {
  steer: {
    draft: "Press ↵ to steer. The agent reads your message during turn 4.",
    sent: "The agent read the message mid-turn and changed course. Turn 4 goes on, with no new turn.",
    next: "",
  },
  queue: {
    draft: "Press ⌘↵ to queue. The message waits until turn 4 ends.",
    sent: "The message waits in the strip above the composer. You can still cancel it.",
    next: "Turn 4 ended, so the queued message started turn 5.",
  },
};

/** A Working turn and one message: steer it into the turn (↵) or queue it for the next (⌘↵). */
export function SteerOrQueue() {
  const [mode, setMode] = useState<Mode>("steer");
  const [phase, setPhase] = useState<Phase>("draft");

  useEffect(() => {
    if (mode !== "queue" || phase !== "sent") return undefined;
    const timer = setTimeout(() => setPhase("next"), WAIT_MS);

    return () => clearTimeout(timer);
  }, [mode, phase]);

  const pick = (next: Mode) => {
    setMode(next);
    setPhase("draft");
  };

  const send = (as: Mode) => {
    if (phase !== "draft") return;
    setMode(as);
    setPhase("sent");
  };

  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    send(event.metaKey || event.ctrlKey ? "queue" : "steer");
  };

  const turn = mode === "queue" && phase === "next" ? 5 : 4;
  const sent = phase !== "draft";

  return (
    <InstrumentFigure
      label="Steer a running turn, or queue a message for the next turn"
      className={CLAUDE_TILE_WASH}
      header={{
        mark: <StateIcon state="working" harness="claude" size={14} />,
        title: "Fix the flaky login test",
        control: (
          <SegmentedControl
            aria-label="How to send"
            variant="well"
            value={mode}
            onValueChange={pick}
            options={[
              { value: "steer", label: <span className="whitespace-nowrap">Steer ↵</span> },
              { value: "queue", label: <span className="whitespace-nowrap">Queue ⌘↵</span> },
            ]}
          />
        ),
      }}
      wells={[
        <Transcript key="turn" mode={mode} phase={phase} />,
        <div key="composer" className="flex flex-col gap-3 p-2">
          <Composer
            harness="claude"
            model="Opus 5.5"
            picker={<HarnessPicker harness="claude" model="Opus 5.5" celestial="ringed" working />}
            working={{ elapsed: turn === 5 ? "4s" : "42s" }}
            strip={mode === "queue" && phase === "sent" ? <QueuedStrip /> : undefined}
            readOnly
            aria-label="Message"
            value={sent ? "" : MESSAGE}
            placeholder={PLACEHOLDER}
            onKeyDown={onKey}
            onSend={() => send(mode)}
            sendDisabled={sent}
          />
          <p aria-live="polite" className="text-body text-text-default px-2 pb-1">
            {SUMMARY[mode][phase]}
          </p>
        </div>,
      ]}
      footer={{
        status: `turn ${turn} · working${mode === "queue" && phase === "sent" ? " · 1 queued" : ""}`,
        action: sent ? (
          <Button size="sm" variant="ghost" onClick={() => setPhase("draft")}>
            Start again
          </Button>
        ) : (
          <Button size="sm" variant="primary" onClick={() => send(mode)}>
            {mode === "steer" ? "Steer" : "Queue"}
            <Kbd variant="plain" className="text-current opacity-70">
              {mode === "steer" ? "↵" : "⌘↵"}
            </Kbd>
          </Button>
        ),
      }}
    />
  );
}
