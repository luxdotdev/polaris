"use client";

/**
 * Talk to a working agent (MX-E): tap the mic, the host's transcription fills the composer word
 * by word, and Send steers the running turn. After `apps/mobile/src/composer` and `thread`.
 */
import { Button, Celestial, cn, Dither } from "@polaris/ui";
import { type ReactNode, useEffect, useState } from "react";
import { PhoneBeside, PhoneFrame } from "./phone-frame";
import { MKicker } from "./phone-kit";

export type Phase = "idle" | "listening" | "heard" | "sent";

const WORDS = "Use the retry helper in test utils instead of the sleep".split(" ");

const WORD_MS = 260;

export function ThreadHeader() {
  return (
    <div className="border-hairline flex items-center gap-2.5 border-b px-3 pt-1 pb-2.5">
      <svg
        width="10"
        height="16"
        viewBox="0 0 10 16"
        aria-hidden="true"
        className="text-text-default"
      >
        <path
          d="M8 2L2 8l6 6"
          className="fill-none stroke-current"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </svg>
      <Celestial body="storm" harness="claude" size={24} working />
      <div className="min-w-0 flex-1">
        <p className="text-text-strong truncate text-[14px] font-semibold">
          Fix the flaky login test
        </p>
        <p className="text-text-subtle text-[11.5px]">Working · turn 3</p>
      </div>
    </div>
  );
}

function ToolWell({ children }: { readonly children: ReactNode }) {
  return (
    <div className="bg-well border-hairline text-text-default rounded-[10px] border px-2.5 py-1.5 font-mono text-[10.5px] leading-4">
      {children}
    </div>
  );
}

export function Thread({ phase }: { readonly phase: Phase }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-end gap-2.5 overflow-hidden px-3.5 pb-2">
      <p className="text-text-default text-[13px] leading-[18px]">
        The second login fails when the session cookie arrives late. I will add a short sleep before
        it.
      </p>
      <ToolWell>
        <p>Read test/login.test.ts</p>
        <p>Ran bun test login · 1 failed</p>
      </ToolWell>
      {phase === "sent" ? (
        <>
          <div className="flex flex-col items-end gap-1">
            <p className="bg-raised text-text-strong max-w-[210px] rounded-[16px] px-3 py-1.5 text-[13px] leading-[18px]">
              {WORDS.join(" ")}
            </p>
            <span className="text-text-subtle text-[10.5px]">Steered this turn</span>
          </div>
          <ToolWell>
            <p className="text-text-strong">Read test/utils/retry.ts</p>
          </ToolWell>
        </>
      ) : null}
    </div>
  );
}

function Mic({ on }: { readonly on: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true">
      <rect
        x="7"
        y="2.5"
        width="6"
        height="10"
        rx="3"
        className={cn("stroke-current", on ? "fill-current" : "fill-none")}
        strokeWidth="1.5"
      />
      <path
        d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5"
        className="fill-none stroke-current"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Composer({
  phase,
  heard,
  onMic,
  onSend,
}: {
  readonly phase: Phase;
  readonly heard: number;
  readonly onMic: () => void;
  readonly onSend: () => void;
}) {
  const text = phase === "listening" || phase === "heard" ? WORDS.slice(0, heard).join(" ") : "";
  const canSend = phase === "heard";

  return (
    <div className="flex flex-col gap-1.5 px-2.5 pb-6">
      <div className="bg-panel border-hairline flex h-[30px] items-center gap-2 rounded-full border px-3">
        <Dither hue="claude" size={10} moving intensity={0.9} />
        <span className="text-text-default flex-1 truncate text-[11.5px]">
          Claude Code is working
        </span>
        <span className="text-text-subtle text-[11.5px]">Queue</span>
      </div>
      <div className="bg-panel border-hairline flex flex-col gap-2 rounded-[20px] border px-3 pt-2.5 pb-2">
        <p
          aria-live="polite"
          className={cn(
            "min-h-[36px] text-[13px] leading-[18px]",
            text === "" ? "text-text-subtle" : "text-text-strong"
          )}
        >
          {text === "" ? "Steer this turn" : text}
        </p>
        <div className="text-text-subtle flex items-center gap-2.5">
          <span className="border-hairline text-text-default rounded-full border px-2 py-0.5 text-[11px]">
            Opus 5.5
          </span>
          <span className="flex-1" />
          <svg width="15" height="15" viewBox="0 0 20 20" aria-hidden="true">
            <path
              d="M13.5 6.5l-5.8 5.8a1.6 1.6 0 0 0 2.3 2.3l6-6a3.2 3.2 0 0 0-4.5-4.5l-6 6a4.8 4.8 0 0 0 6.8 6.8l5-5"
              className="fill-none stroke-current"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
          <button
            type="button"
            onClick={onMic}
            aria-label={phase === "listening" ? "Stop dictating" : "Dictate"}
            className={cn(
              "grid size-7 cursor-pointer place-items-center rounded-full",
              phase === "listening"
                ? "bg-needs-you-fill text-needs-you-text"
                : "text-text-default hover:bg-fill-hover"
            )}
          >
            <Mic on={phase === "listening"} />
          </button>
          {text === "" ? (
            <span
              aria-label="Stop"
              role="img"
              className="bg-fill-selected grid size-7 place-items-center rounded-full"
            >
              <span className="bg-text-strong size-[9px] rounded-[2px]" />
            </span>
          ) : (
            <button
              type="button"
              onClick={onSend}
              disabled={!canSend}
              aria-label="Send"
              className={cn(
                "bg-starlight text-ground grid size-7 place-items-center rounded-full",
                canSend ? "cursor-pointer" : "opacity-40"
              )}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d="M8 13V3M3.8 7.2L8 3l4.2 4.2"
                  className="fill-none stroke-current"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

const TEXT: Record<Phase, string> = {
  idle: "The agent is in the middle of a turn. Tap the mic in the phone's composer and speak.",
  listening:
    "The phone streams your voice to the host, and the host's transcription fills the field as you talk. Tap the mic again to stop.",
  heard: "Read what the host heard, and fix a word if you need to. Then tap Send.",
  sent: "The message steers the running turn. The agent reads it and changes course, with no new turn.",
};

/** A working thread: dictate a message and steer the turn with it. */
export function PhoneVoiceSteer() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [heard, setHeard] = useState(0);

  // Once every word is heard, listening reads as heard; nothing sets state for it.
  const done = phase === "listening" && heard >= WORDS.length;
  const shown: Phase = done ? "heard" : phase;

  useEffect(() => {
    if (phase !== "listening" || done) return undefined;
    const timer = setTimeout(() => setHeard((n) => n + 1), WORD_MS);

    return () => clearTimeout(timer);
  }, [phase, done, heard]);

  const mic = () => {
    if (shown === "listening") return setPhase("heard");

    setHeard(0);
    setPhase("listening");
  };

  return (
    <PhoneBeside
      label="Dictate a message on the phone and steer a working turn"
      phone={
        <PhoneFrame label="An agent session's thread with the composer" height={560}>
          <ThreadHeader />
          <Thread phase={shown} />
          <Composer phase={shown} heard={heard} onMic={mic} onSend={() => setPhase("sent")} />
        </PhoneFrame>
      }
      aside={
        <>
          <MKicker>{shown === "sent" ? "Steered" : "Try the mic in the phone"}</MKicker>
          <p aria-live="polite" className="text-site-copy text-[15px] leading-6">
            {TEXT[shown]}
          </p>
          {shown === "idle" ? null : (
            <span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setHeard(0);
                  setPhase("idle");
                }}
              >
                Start again
              </Button>
            </span>
          )}
        </>
      }
    />
  );
}
