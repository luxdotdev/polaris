"use client";

/**
 * Home on the phone (MX-C): the summary, the needs you hero with its pager, and working and recent
 * rows across three hosts. Answer the hero's requests and watch the summary and sections follow.
 */
import { Button, Celestial, cn } from "@polaris/ui";
import { useState } from "react";
import { PhoneBeside, PhoneFrame } from "./phone-frame";
import {
  LargeTitle,
  MButton,
  MKicker,
  Pill,
  Ridge,
  type RowMock,
  SessionRow,
  StarMark,
  TabBar,
} from "./phone-kit";

/** 0: two requests wait; 1: the command is answered; 2: both are answered. */
export type Step = 0 | 1 | 2;

const BILLING: RowMock = {
  key: "billing",
  title: "Migrate billing schema",
  state: "working",
  body: "banded",
  rest: "Applying the migration to staging · turn 7 · mac-studio",
};

const FLAKE: RowMock = {
  key: "flake",
  title: "Fix the flaky login test",
  state: "working",
  harness: "codex",
  body: "storm",
  rest: "Starting from main, as you said · turn 3 · devbox",
};

const WORKING: readonly RowMock[] = [
  {
    key: "docs",
    title: "Write the relay docs",
    state: "working",
    body: "cratered",
    rest: "The pairing section is next · turn 12 · mac-studio",
  },
  {
    key: "bench",
    title: "Profile the idle daemon",
    state: "working",
    harness: "codex",
    body: "polar",
    rest: "Idle CPU is flat; checking timers · turn 2 · devbox",
  },
];

const RECENT: readonly RowMock[] = [
  {
    key: "pi",
    title: "Upgrade the Pi's daemon",
    state: "idle",
    body: "dwarf",
    lead: "Ready to review",
    rest: "turn 4 · lucas-rpi",
    age: "2h",
  },
];

function Pager({ index, count }: { readonly index: number; readonly count: number }) {
  return (
    <span className="flex gap-1">
      {Array.from({ length: count }, (_, i) => (
        <span
          key={i}
          className={cn(
            "size-[5px] rounded-full",
            i === index ? "bg-text-strong" : "bg-text-faint"
          )}
        />
      ))}
    </span>
  );
}

function CommandPage({ onAnswer }: { readonly onAnswer: () => void }) {
  return (
    <>
      <p className="text-needs-you-text text-[12px] font-medium">Wants to run a command</p>
      <div className="bg-well text-text-default rounded-[8px] px-2.5 py-2 font-mono text-[11px] leading-4">
        $ bun run db:migrate
      </div>
      <div className="flex flex-wrap gap-1.5">
        <MButton kind="filled" onClick={onAnswer}>
          Approve
        </MButton>
        <MButton onClick={onAnswer}>Always here</MButton>
        <MButton kind="quiet" onClick={onAnswer}>
          Deny
        </MButton>
      </div>
    </>
  );
}

function QuestionPage({ onAnswer }: { readonly onAnswer: () => void }) {
  return (
    <>
      <p className="text-[12.5px] leading-[17px]">
        <span className="text-needs-you-text font-medium">Asks · </span>
        <span className="text-text-strong">Which base for the fix branch?</span>
      </p>
      <div className="flex flex-wrap gap-1.5">
        <MButton kind="filled" onClick={onAnswer}>
          main
        </MButton>
        <MButton onClick={onAnswer}>release/0.9</MButton>
        <MButton kind="quiet" onClick={onAnswer}>
          Reply…
        </MButton>
      </div>
    </>
  );
}

/** The raised needs you card: one page per waiting agent session, answered in place. */
function Hero({ step, onAnswer }: { readonly step: Step; readonly onAnswer: () => void }) {
  const first = step === 0;
  const row = first ? BILLING : FLAKE;

  return (
    <div className="bg-raised border-hairline mx-2.5 flex flex-col gap-2 rounded-[18px] border p-2.5">
      <div className="flex items-center justify-between">
        <MKicker className="text-needs-you-text">
          {first ? "Needs you · 1 of 2" : "Needs you"}
        </MKicker>
        {first ? <Pager index={0} count={2} /> : null}
      </div>
      <div className="flex gap-2">
        <Celestial body={row.body ?? "ringed"} harness={row.harness ?? "claude"} size={24} />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div>
            <div className="flex items-start gap-2">
              <span className="text-text-strong flex-1 text-[14.5px] leading-[19px] font-medium">
                {row.title}
              </span>
              <span className="text-text-subtle font-mono text-[10.5px]">
                {first ? "4m" : "18m"}
              </span>
            </div>
            <span className="text-text-subtle text-[12px]">
              {first ? "Claude Code · mac-studio · billing" : "Codex · devbox · polaris"}
            </span>
          </div>
          {first ? <CommandPage onAnswer={onAnswer} /> : <QuestionPage onAnswer={onAnswer} />}
        </div>
      </div>
    </div>
  );
}

function Summary({ step }: { readonly step: Step }) {
  const needs = 2 - step;

  return (
    <p className="px-4 text-[12px] leading-[17px] tabular-nums">
      {needs > 0 ? (
        <span className="text-needs-you-text font-medium">{needs} need you · </span>
      ) : null}
      <span className="text-text-subtle">{2 + step} working · lucas-rpi reconnecting</span>
    </p>
  );
}

export function HomeScreen({
  step,
  onAnswer,
}: {
  readonly step: Step;
  readonly onAnswer: () => void;
}) {
  const working = [...(step >= 1 ? [BILLING] : []), ...(step >= 2 ? [FLAKE] : []), ...WORKING];
  const needs = 2 - step;

  return (
    <div className="flex flex-col gap-2.5 pt-1">
      <LargeTitle
        trailing={
          <span className="flex gap-1.5">
            {needs > 0 ? (
              <span className="bg-needs-you-fill text-needs-you-text inline-flex h-[26px] items-center gap-1 rounded-full px-2 font-mono text-[11px] font-medium">
                <StarMark size={10} />
                {needs}
              </span>
            ) : null}
            <Pill>
              <span className="bg-text-faint size-1.5 rounded-full" />3 hosts
            </Pill>
          </span>
        }
      >
        Sessions
      </LargeTitle>
      <Summary step={step} />
      <div className="flex gap-1.5 overflow-hidden px-4">
        <Pill active>All workspaces</Pill>
        <Pill>billing</Pill>
        <Pill>polaris</Pill>
      </div>
      {step < 2 ? <Hero step={step} onAnswer={onAnswer} /> : null}
      <div className="flex flex-col gap-1.5 px-3">
        <MKicker className="px-1 pt-1">Working · {working.length}</MKicker>
        {working.map((row) => (
          <SessionRow key={row.key} row={row} />
        ))}
        <MKicker className="px-1 pt-2">Recent</MKicker>
        {RECENT.map((row) => (
          <SessionRow key={row.key} row={row} />
        ))}
      </div>
    </div>
  );
}

const LINES: Record<Step, string> = {
  0: "Two agent sessions wait on you, on two hosts. The card shows the first. Answer it in place.",
  1: "mac-studio runs the migration, and that agent session moves to Working. The card shows the next request: a question from devbox.",
  2: "Nothing needs you now. Both agent sessions work again, and the badge in the header is gone.",
};

/** Home with two waiting requests that you can answer from the hero card. */
export function PhoneHome() {
  const [step, setStep] = useState<Step>(0);
  const answer = () => setStep((s) => (s === 0 ? 1 : 2));

  return (
    <PhoneBeside
      label="Home on the phone: answer two waiting requests from the needs you card"
      phone={
        <PhoneFrame label="The Mobile App's Home screen" height={620}>
          <HomeScreen step={step} onAnswer={answer} />
          <Ridge />
          <TabBar reviewCount={1} />
        </PhoneFrame>
      }
      aside={
        <>
          <MKicker>{step === 2 ? "All answered" : `Step ${step + 1} · try the buttons`}</MKicker>
          <p aria-live="polite" className="text-site-copy text-[15px] leading-6">
            {LINES[step]}
          </p>
          <ul className="text-site-muted flex list-disc flex-col gap-1.5 pl-5 text-[14px] leading-[21px]">
            <li>
              The summary counts every host: what needs you, what works, and any host that is not
              connected.
            </li>
            <li>The chips filter Home to one workspace.</li>
            <li>Working rows show the start of the agent's latest reply, the turn and the host.</li>
          </ul>
          {step === 0 ? null : (
            <span>
              <Button size="sm" variant="ghost" onClick={() => setStep(0)}>
                Start again
              </Button>
            </span>
          )}
        </>
      }
    />
  );
}
