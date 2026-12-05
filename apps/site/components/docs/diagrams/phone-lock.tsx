"use client";

/**
 * Answer from the lock screen (MX-AY): the Needs You push arrives, a long press shows its actions,
 * Face ID confirms Approve, and the agent session on mac-studio goes back to Working.
 */
import { cn } from "@polaris/ui";
import type { ReactNode } from "react";
import { StepButtons, useStepper } from "./instrument";
import { PhoneBeside, PhoneFrame } from "./phone-frame";
import { MKicker, Ridge, StarMark } from "./phone-kit";
import { type CardStep, SessionCard } from "./session-card";

const STEPS = 4;

/** The app's icon: the Polaris star on the night ground. */
export function AppIcon({ size = 30 }: { readonly size?: number }) {
  return (
    <span
      className="grid shrink-0 place-items-center rounded-[8px] bg-[#0a0d1a] text-[#bcd3ff]"
      style={{ width: size, height: size }}
    >
      <StarMark size={Math.round(size * 0.5)} />
    </span>
  );
}

/** The lock screen's date, the inline widget (W1) and the large time. */
export function LockClock({ widget }: { readonly widget: ReactNode }) {
  return (
    <div className="text-text-strong relative flex flex-col items-center pt-3">
      <span className="text-[13px] font-medium whitespace-nowrap">
        Fri, Dec 4 <span className="text-text-default">· {widget}</span>
      </span>
      <span className="text-[66px] leading-[72px] font-semibold tracking-[-0.02em] tabular-nums">
        9:41
      </span>
    </div>
  );
}

const GLASS =
  "bg-[color-mix(in_oklab,var(--color-raised)_88%,transparent)] border border-hairline backdrop-blur";

const STARS: ReadonlyArray<readonly [number, number]> = [
  [12, 18],
  [30, 9],
  [52, 22],
  [70, 12],
  [86, 26],
  [22, 40],
  [64, 44],
  [90, 52],
  [8, 60],
  [44, 58],
];

/** A night wallpaper: a few stars and the horizon, so the lock screen reads as one. */
export function Wallpaper() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
      <div className="absolute inset-0 bg-[radial-gradient(120%_70%_at_50%_100%,color-mix(in_oklab,var(--color-starlight)_16%,transparent),transparent)]" />
      {STARS.map(([x, y]) => (
        <span
          key={`${x}.${y}`}
          className="bg-text-subtle absolute size-[2px]"
          style={{ left: `${x}%`, top: `${y}%` }}
        />
      ))}
      <Ridge className="h-[60px]" />
    </div>
  );
}

/** The push as iOS shows it: title, host-first subtitle, the request in the body. */
export function Notification({ expanded = false }: { readonly expanded?: boolean }) {
  return (
    <div className={cn("rounded-[20px] px-3 py-2.5", GLASS)}>
      <div className="flex gap-2.5">
        <AppIcon />
        <div className="min-w-0 flex-1 text-[12.5px] leading-[16px]">
          <div className="flex items-baseline gap-2">
            <span className="text-text-strong flex-1 font-semibold">Claude Code needs you</span>
            <span className="text-text-subtle text-[11px]">now</span>
          </div>
          <p className="text-text-strong truncate">mac-studio · Migrate billing schema</p>
          <p className="text-text-default">Run a command</p>
          <p className={cn("text-text-default font-mono text-[11px]", !expanded && "truncate")}>
            bun run db:migrate
          </p>
        </div>
      </div>
    </div>
  );
}

function Actions({ onApprove }: { readonly onApprove: () => void }) {
  const row = "flex h-[42px] w-full items-center px-4 text-[14px] text-left";

  return (
    <div
      className={cn("divide-hairline flex flex-col divide-y overflow-hidden rounded-[16px]", GLASS)}
    >
      <button
        type="button"
        onClick={onApprove}
        className={cn(row, "text-text-strong hover:bg-fill-hover cursor-pointer font-medium")}
      >
        Approve
      </button>
      <span className={cn(row, "text-text-strong")}>Always here</span>
      <span className={cn(row, "text-failed-text")}>Deny</span>
    </div>
  );
}

function FaceId() {
  return (
    <div className="flex flex-col items-center gap-3 pt-16">
      <svg
        width="64"
        height="64"
        viewBox="0 0 64 64"
        aria-hidden="true"
        className="text-text-strong"
      >
        <path
          d="M4 18V10a6 6 0 0 1 6-6h8M46 4h8a6 6 0 0 1 6 6v8M60 46v8a6 6 0 0 1-6 6h-8M18 60h-8a6 6 0 0 1-6-6v-8M22 24v5M42 24v5M32 24v13h-3M24 44c4 4 12 4 16 0"
          className="fill-none stroke-current"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span className="text-text-strong text-[14px] font-medium">Face ID</span>
    </div>
  );
}

function Widget({ answered }: { readonly answered: boolean }) {
  return answered ? (
    <span>✦ 4 working</span>
  ) : (
    <span>
      ✦ <span className="text-needs-you-text">1 need you</span> · 3 working
    </span>
  );
}

function LockScreen({
  index,
  onApprove,
}: {
  readonly index: number;
  readonly onApprove: () => void;
}) {
  return (
    <div className="relative isolate flex h-full flex-col px-3">
      <Wallpaper />
      <LockClock widget={<Widget answered={index === 3} />} />
      <div
        className={cn(
          "flex flex-col gap-2 transition-all duration-300",
          index === 1 ? "mt-8" : "mt-auto mb-16"
        )}
      >
        {index === 2 ? <FaceId /> : null}
        {index < 2 ? <Notification expanded={index === 1} /> : null}
        {index === 1 ? <Actions onApprove={onApprove} /> : null}
        {index === 3 ? (
          <p className="text-text-subtle text-center text-[12px]">No notifications</p>
        ) : null}
      </div>
    </div>
  );
}

const STORY: ReadonlyArray<{ readonly kicker: string; readonly text: string }> = [
  {
    kicker: "Your phone buzzes",
    text: "The agent on mac-studio wants to run a migration. The notification names the host first, then the agent session, then the command.",
  },
  {
    kicker: "Press and hold",
    text: "The notification opens with Approve, Always here and Deny. Press Approve on the phone.",
  },
  {
    kicker: "Confirm it is you",
    text: "Each answer asks for Face ID or your passcode. The app does not open.",
  },
  {
    kicker: "Back to work",
    text: "The answer reaches mac-studio through the Polaris Relay. The agent runs the command, and the agent session goes from Needs You to Working.",
  },
];

const BEFORE: readonly CardStep[] = [
  { text: "Wrote migrations/0042_billing.sql" },
  { text: "Wants to run bun run db:migrate", current: true },
];

const AFTER: readonly CardStep[] = [
  { text: "Wrote migrations/0042_billing.sql" },
  { text: "Ran bun run db:migrate · 12 tables" },
  { text: "Checking the row counts", current: true },
];

/** The lock-screen approval, step by step, beside the agent session it answers. */
export function PhoneLockApproval() {
  const { index, last, go, onKeyDown } = useStepper(STEPS);
  const done = index === last;
  const story = STORY[index] ?? STORY[0];

  return (
    <div onKeyDown={onKeyDown} tabIndex={-1} className="outline-none">
      <PhoneBeside
        label="Approve a command from the lock screen"
        phone={
          <PhoneFrame label="The iPhone lock screen with a Polaris notification" lockScreen>
            <LockScreen index={index} onApprove={() => go(2)} />
          </PhoneFrame>
        }
        aside={
          <>
            <MKicker>
              {index + 1} of {STEPS} · {story?.kicker}
            </MKicker>
            <p aria-live="polite" className="text-site-copy min-h-[72px] text-[15px] leading-6">
              {story?.text}
            </p>
            <SessionCard
              state={done ? "working" : "needs-you"}
              title="Migrate billing schema"
              kicker={["on mac-studio", "turn 7", done ? "working" : "waiting for you"]}
              steps={done ? AFTER : BEFORE}
              status={done ? "back to working" : "1 request waiting"}
              action={<StepButtons index={index} last={last} go={go} />}
            />
          </>
        }
      />
    </div>
  );
}
