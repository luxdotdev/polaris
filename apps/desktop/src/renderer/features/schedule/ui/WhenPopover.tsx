/**
 * The When popover (DESIGN.md, New schedule; Paper SC1 states 02 and 05): the user types plain
 * words, the Daemon reads them once (`schedules.readTime`) and the reading shows the rule back
 * before Set. Presets need no model. Words it can't read say so, and Set stays off.
 */
import type { ScheduleTimeReading } from "@polaris/protocol";
import {
  Button,
  CheckIcon,
  cn,
  INPUT_BASE,
  Kbd,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@polaris/ui";
import { Match } from "effect";
import { type ReactNode, useEffect, useState } from "react";
import type { IpcError, Result } from "../../../../shared/api.ts";
import { PRESETS, presetWhen, type ScheduleWhen } from "../model/when.ts";

/** How long typing must pause before the words are read. */
const READ_AFTER_MS = 400;

export const UNREADABLE =
  "Polaris couldn't read that as a time. Try “tomorrow at 9” or “every weekday at 8”.";

export type Reading =
  | { readonly kind: "idle" }
  | { readonly kind: "reading" }
  | { readonly kind: "read"; readonly when: ScheduleWhen }
  | { readonly kind: "unreadable" }
  | { readonly kind: "refused"; readonly message: string };

const READING: Reading = { kind: "reading" };

const IDLE: Reading = { kind: "idle" };

/** The Daemon's answer as the popover shows it. */
export const readingOf = (result: Result<ScheduleTimeReading>, hostName: string): Reading => {
  if (!result.ok) return { kind: "refused", message: refusal(result.error, hostName) };

  return Match.valueTags(result.value, {
    Read: ({ rule, zone, reading, nextFiringAt }) => ({
      kind: "read" as const,
      when: { rule, zone, reading, nextFiringAt },
    }),
    Unreadable: () => ({ kind: "unreadable" as const }),
  });
};

/** Failures of the link to the Host rather than of the reading: their own words would be noise. */
const UNREACHABLE = new Set([
  "TransportError",
  "ConnectFailure",
  "NotConnected",
  "UnknownHost",
  "RpcClientError",
  "Timeout",
  "TimeoutError",
]);

const refusal = (error: IpcError, hostName: string) => {
  if (error.code === "ScheduleTimeReaderUnavailable")
    return "No harness on this host can read words right now. Pick a preset instead.";

  if (UNREACHABLE.has(error.code))
    return `Polaris couldn't reach ${hostName} to read that. Pick a preset, or try again once it's back.`;

  return error.message;
};

export interface WhenPopoverProps {
  /** The time phrase in the "Runs…" sentence: the trigger. */
  readonly phrase: ReactNode;
  readonly value: ScheduleWhen | null;
  readonly onSet: (when: ScheduleWhen) => void;
  /** Reads words as a time on the Host (`schedules.readTime`). */
  readonly read: (words: string, zone: string) => Promise<Result<ScheduleTimeReading>>;
  readonly zone: string;
  /** The Host in a sentence ("this Mac", "devbox"), for a reading that couldn't reach it. */
  readonly hostName: string;
  readonly now: () => Date;
  /** Opened from outside, e.g. Schedule pressed with no time set. */
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** Reads the words a moment after typing stops; a newer word or a close drops the answer. */
const useReading = (
  words: string,
  zone: string,
  read: WhenPopoverProps["read"],
  hostName: string
): Reading => {
  const text = words.trim();
  const asked = `${zone}\u0000${text}`;
  const [answer, setAnswer] = useState<{ readonly asked: string; readonly reading: Reading }>();

  useEffect(() => {
    if (text === "") return undefined;
    let live = true;

    const timer = setTimeout(() => {
      void read(text, zone).then((result) => {
        if (live) setAnswer({ asked, reading: readingOf(result, hostName) });
      });
    }, READ_AFTER_MS);

    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [asked, text, zone, read, hostName]);

  if (text === "") return IDLE;

  return answer?.asked === asked ? answer.reading : READING;
};

const ReadingLine = ({ reading }: { readonly reading: Reading }) =>
  Match.value(reading).pipe(
    Match.discriminatorsExhaustive("kind")({
      idle: () => null,
      reading: () => (
        <p className="text-caption text-text-subtle px-0.5" role="status">
          Reading…
        </p>
      ),
      read: ({ when }) => {
        const [rule, ...rest] = when.reading.split(" · ");

        return (
          <p
            className="text-body flex items-center gap-2 px-0.5"
            role="status"
            data-testid="when-reading"
          >
            <CheckIcon size={12} className="text-text-subtle shrink-0" />
            <span className="text-text-default font-medium">{rule}</span>
            {rest.length === 0 ? null : (
              <span className="text-text-subtle truncate">· {rest.join(" · ")}</span>
            )}
          </p>
        );
      },
      unreadable: () => (
        <p className="text-body text-text-default px-0.5" role="status">
          {UNREADABLE}
        </p>
      ),
      refused: ({ message }) => (
        <p className="text-body text-text-default px-0.5" role="status">
          {message}
        </p>
      ),
    })
  );

/** What happens to a time the Host sleeps through (ADR 0145's grace periods). */
const graceNote = (when: ScheduleWhen | null) =>
  when === null
    ? null
    : Match.valueTags(when.rule, {
        Once: () => "Runs late if this host is off then",
        Cron: () => "Skipped if this host is off for more than an hour",
      });

export const WhenPopover = ({
  phrase,
  value,
  onSet,
  read,
  zone,
  hostName,
  now,
  open,
  onOpenChange,
}: WhenPopoverProps) => {
  const [words, setWords] = useState("");
  const reading = useReading(open ? words : "", zone, read, hostName);
  const pending = reading.kind === "read" ? reading.when : null;

  const set = (when: ScheduleWhen | null) => {
    if (when === null) return;
    onSet(when);
    onOpenChange(false);
  };

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        className="decoration-text-faint text-text-strong cursor-default underline decoration-dotted underline-offset-4"
        data-testid="when"
      >
        {phrase}
      </PopoverTrigger>
      <PopoverContent
        align="center"
        className="flex w-[380px] flex-col gap-3.5 text-left"
        data-testid="when-popover"
      >
        <div className="flex flex-col gap-2">
          <label htmlFor="schedule-when" className="text-caption text-text-subtle">
            When
          </label>
          <input
            id="schedule-when"
            autoFocus
            value={words}
            maxLength={200}
            placeholder="every weekday at 9"
            onChange={(event) => setWords(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              set(pending);
            }}
            className={cn(
              INPUT_BASE,
              "bg-well focus-visible:border-starlight/40 h-9 px-3 outline-none"
            )}
          />
          <ReadingLine reading={reading} />
        </div>
        <div className="flex gap-1" role="group" aria-label="Presets">
          {PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className="bg-fill-hover hover:bg-fill-selected text-caption text-text-default h-[calc(var(--spacing-row)-6px)] shrink-0 cursor-default rounded-full px-2 whitespace-nowrap"
              onClick={() => set(presetWhen(preset, zone, now()))}
            >
              {preset}
            </button>
          ))}
        </div>
        <div className="border-hairline flex items-center gap-1.5 border-t px-0.5 pt-2.5">
          <span className="text-caption text-text-subtle min-w-0 flex-1 truncate">
            {graceNote(pending ?? value)}
          </span>
          <Button
            variant="primary"
            size="sm"
            disabled={pending === null}
            onClick={() => set(pending)}
          >
            Set
            <Kbd variant="plain">↵</Kbd>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
};
