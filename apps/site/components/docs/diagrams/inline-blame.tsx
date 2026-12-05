"use client";

import { Celestial, cn, type Harness, harnessHue, harnessTextVar, Kicker } from "@polaris/ui";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { Syntax } from "./editor-syntax";
import { InstrumentFigure } from "./instrument";

type Body = "ringed" | "banded";

type Session = {
  readonly title: string;
  readonly harness: Harness;
  readonly body: Body;
  /** "turn 12", "turns 12–14", "Working · turn 15", as the card words it. */
  readonly detail: string;
  readonly time: string;
};

type Commit = { readonly subject: string; readonly author: string; readonly sha: string };

type Line = {
  readonly code: string;
  /** "Ana Ruiz, Yesterday", or "Not committed". */
  readonly lead: string;
  readonly commit: (Commit & { readonly time: string }) | null;
  readonly kicker: "This week" | "Earlier" | "Not committed";
  readonly sessions: readonly Session[];
};

const WEBHOOKS: Session = {
  title: "Retry failed webhooks",
  harness: "claude",
  body: "ringed",
  detail: "turns 12–14",
  time: "Yesterday",
};

const CAP: Session = {
  title: "Cap the retry loop",
  harness: "codex",
  body: "banded",
  detail: "turn 3",
  time: "2 hours ago",
};

const LINES: readonly Line[] = [
  {
    code: 'import { sleep } from "./time";',
    lead: "Ana Ruiz, 3 weeks ago",
    commit: { subject: "Add the job runner", author: "Ana Ruiz", sha: "4c19e2a", time: "Nov 13" },
    kicker: "Earlier",
    sessions: [],
  },
  {
    code: "async function withRetry(run: Job) {",
    lead: "Ana Ruiz, Yesterday",
    commit: { subject: "Retry failed jobs", author: "Ana Ruiz", sha: "8e41d07", time: "Yesterday" },
    kicker: "This week",
    sessions: [{ ...WEBHOOKS, detail: "turn 12" }],
  },
  {
    code: "  for (let i = 0; i < MAX_TRIES; i++) {",
    lead: "Ana Ruiz, 2 hours ago",
    commit: { subject: "Cap retries", author: "Ana Ruiz", sha: "b27f9c3", time: "2 hours ago" },
    kicker: "This week",
    sessions: [CAP, WEBHOOKS],
  },
  {
    code: "    try { return await run(); }",
    lead: "Ana Ruiz, Yesterday",
    commit: { subject: "Retry failed jobs", author: "Ana Ruiz", sha: "8e41d07", time: "Yesterday" },
    kicker: "This week",
    sessions: [{ ...WEBHOOKS, detail: "turn 12" }],
  },
  {
    code: "    catch { await sleep(backoff(i)); }",
    lead: "Not committed",
    commit: null,
    kicker: "Not committed",
    sessions: [{ ...WEBHOOKS, detail: "Working · turn 15", time: "now" }],
  },
];

/** The annotation's session part: one session by its title, several by their count. */
const sessionsText = (sessions: readonly Session[]) =>
  sessions.length === 1 ? (sessions[0]?.title ?? "") : `${sessions.length} sessions`;

/** The card's footer, as `origins/model.ts` words it. */
const footer = (line: Line) => {
  const n = line.sessions.length;
  const count = n === 0 ? "no sessions" : `${n} session${n === 1 ? "" : "s"}`;

  if (line.commit === null) return `Not committed · ${count}`;

  return n === 0 ? "1 commit · no sessions" : `${count} · 1 commit`;
};

function Annotation({ line }: { readonly line: Line }) {
  return (
    <span className="text-caption text-text-subtle flex min-w-0 items-center gap-1.5 font-sans">
      <span className="shrink-0">{line.lead}</span>
      {line.sessions.length === 0 ? null : (
        <>
          <span className="text-text-subtle">·</span>
          <span className="flex shrink-0 -space-x-1">
            {line.sessions.slice(0, 2).map((s) => (
              <Celestial key={s.title} body={s.body} harness={s.harness} size={16} />
            ))}
          </span>
          <span className="max-w-[200px] truncate">{sessionsText(line.sessions)}</span>
        </>
      )}
    </span>
  );
}

function CodeLines({
  at,
  onPick,
}: {
  readonly at: number;
  readonly onPick: (index: number) => void;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.key === "ArrowDown") onPick(Math.min(LINES.length - 1, at + 1));

    if (event.key === "ArrowUp") onPick(Math.max(0, at - 1));
  };

  return (
    <ul
      aria-label="Lines of retry.ts. Choose a line to move the cursor to it."
      onKeyDown={onKeyDown}
      className="py-2"
    >
      {LINES.map((line, i) => (
        <li key={line.code}>
          <button
            type="button"
            aria-pressed={i === at}
            onClick={() => onPick(i)}
            className={cn(
              "flex w-full cursor-default flex-wrap items-center gap-x-6 gap-y-0.5 py-0.5 pr-4 text-left",
              "focus-visible:outline-starlight outline-offset-[-2px] focus-visible:outline-2",
              i === at ? "bg-fill-hover" : "hover:bg-fill-hover/60"
            )}
          >
            <span className="flex min-w-0">
              <span className="text-text-subtle tabular w-9 shrink-0 pr-3 text-right font-mono text-[12px] leading-5">
                {i + 1}
              </span>
              <Syntax text={line.code} className="font-mono text-[12px] leading-5 whitespace-pre" />
            </span>
            {i === at ? (
              <span className="pl-9">
                <Annotation line={line} />
              </span>
            ) : null}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Row({
  glyph,
  title,
  detail,
  time,
}: {
  readonly glyph: ReactNode;
  readonly title: string;
  readonly detail: ReactNode;
  readonly time: string;
}) {
  return (
    <li className="flex items-center gap-2 rounded-[10px] px-2 py-1.5">
      <span className="flex w-6 shrink-0 items-center justify-center">{glyph}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-body text-text-strong">{title}</span>
        <span className="text-caption text-text-subtle">{detail}</span>
      </span>
      <span className="text-caption text-text-subtle tabular shrink-0 text-right">{time}</span>
    </li>
  );
}

function CommitGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="text-text-subtle">
      <circle cx="8" cy="8" r="2.5" fill="none" stroke="currentColor" />
      <path d="M1 8h4.5M10.5 8H15" stroke="currentColor" />
    </svg>
  );
}

/** The hover card's rows (⌥B): the commit that last touched the line, then the sessions. */
function OriginRows({ line }: { readonly line: Line }) {
  return (
    <div className="flex flex-col px-2 pb-2">
      <Kicker className="px-2 pt-3 pb-1">{line.kicker}</Kicker>
      <ul className="flex flex-col">
        {line.commit === null ? null : (
          <Row
            glyph={<CommitGlyph />}
            title={line.commit.subject}
            detail={
              <>
                {line.commit.author} · <span className="font-mono">{line.commit.sha}</span>
              </>
            }
            time={line.commit.time}
          />
        )}
        {line.sessions.map((s) => (
          <Row
            key={s.title}
            glyph={<Celestial body={s.body} harness={s.harness} size={24} />}
            title={s.title}
            detail={
              <>
                <span style={{ color: harnessTextVar(s.harness) }}>
                  {harnessHue(s.harness).name}
                </span>{" "}
                · {s.detail}
              </>
            }
            time={s.time}
          />
        ))}
      </ul>
      {line.sessions.length === 0 ? (
        <p className="text-caption text-text-subtle py-1.5 pr-2 pl-10">
          No session wrote this line.
        </p>
      ) : null}
    </div>
  );
}

/** Inline blame with Origins: the cursor line's author, then the agent sessions that wrote it. */
export function InlineBlame() {
  const [at, setAt] = useState(2);
  const line = LINES[at] ?? LINES[0];

  if (line === undefined) return null;

  return (
    <InstrumentFigure
      label="Inline blame: who wrote the line at the cursor, and which agent sessions and turns"
      header={{ title: "retry.ts", state: `line ${at + 1}` }}
      wells={[
        <div key="code" className="overflow-x-auto">
          <CodeLines at={at} onPick={setAt} />
        </div>,
        <div key="card" aria-live="polite">
          <OriginRows line={line} />
        </div>,
      ]}
      footer={{ status: footer(line) }}
    />
  );
}
