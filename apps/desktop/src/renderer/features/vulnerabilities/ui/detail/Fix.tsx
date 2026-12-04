/**
 * Fixes and history (Paper V1, V4). An Open record with a fix says what would make it Fixed;
 * a Fixed one names the Sweep that confirmed it and lists every re-check, counted or not.
 */
import {
  standingFixes,
  type SessionId,
  type Sweep,
  type Vulnerability,
  type VulnerabilityFix,
} from "@polaris/protocol";
import { BranchIcon, cn } from "@polaris/ui";
import { useApp } from "../../../../shell/hooks.ts";
import { fixedCallout, history, waitingLine } from "../../model/history.ts";
import { Age, Kicker, Runner } from "../bits.tsx";

/** The fixing session's title, Session State and branch; null once it's gone from the Host. */
const useSessionLine = (hostKey: string, sessionId: SessionId) => {
  const session = useApp((s) => s.hostModels[hostKey]?.sessions.get(sessionId)?.session);

  const branch = useApp((s) => {
    const worktree = session?.worktreeId;

    return worktree == null
      ? null
      : (s.hostModels[hostKey]?.worktrees.get(worktree)?.branch ?? null);
  });

  return session === undefined ? null : { title: session.title, state: session.state, branch };
};

const FixRow = ({
  hostKey,
  fix,
  onOpenSession,
}: {
  readonly hostKey: string;
  readonly fix: VulnerabilityFix;
  readonly onOpenSession: (sessionId: SessionId) => void;
}) => {
  const line = useSessionLine(hostKey, fix.sessionId);

  return (
    <li className="flex flex-col gap-0.5">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => onOpenSession(fix.sessionId)}
          className="text-body text-text-default hover:text-text-strong min-w-0 flex-1 cursor-default truncate text-left"
        >
          {line?.title ?? fix.note ?? "The fixing session"}
        </button>
        <Runner harness={fix.harness} model={fix.model} />
        {line === null ? null : (
          <span className="text-caption text-text-subtle shrink-0">{line.state}</span>
        )}
        <Age at={fix.at} />
      </div>
      <p className="text-caption text-text-subtle flex min-w-0 items-center gap-1.5">
        {line?.branch == null ? null : (
          <>
            <BranchIcon size={12} className="shrink-0" />
            <span className="text-code-inline min-w-0 truncate font-mono">{line.branch}</span>
            <span aria-hidden="true">·</span>
          </>
        )}
        <span className="font-mono">
          {fix.commit === null ? "no commits yet" : fix.commit.slice(0, 7)}
        </span>
      </p>
    </li>
  );
};

/** An Open record's standing fixes, and what would make it Fixed. */
export const FixSection = ({
  hostKey,
  v,
  onOpenSession,
}: {
  readonly hostKey: string;
  readonly v: Vulnerability;
  readonly onOpenSession: (sessionId: SessionId) => void;
}) => {
  const fixes = standingFixes(v);
  const last = fixes.at(-1);

  if (v.status !== "open" || last === undefined) return null;

  return (
    <section className="flex flex-col gap-2" aria-label="Fix" data-testid="vulnerability-fix">
      <Kicker>Fix</Kicker>
      <ul className="flex flex-col gap-2">
        {fixes.map((fix) => (
          <FixRow
            key={`${fix.sessionId}-${fix.at}`}
            hostKey={hostKey}
            fix={fix}
            onOpenSession={onOpenSession}
          />
        ))}
      </ul>
      <p className="text-caption text-text-subtle">{waitingLine(last)}</p>
    </section>
  );
};

const MARKS = {
  found: "bg-text-subtle",
  fix: "bg-text-subtle",
  counted: "bg-text-strong",
  "not-counted": "border border-text-subtle",
  dismissed: "bg-text-subtle",
} as const;

/** Fixed's callout, then every entry oldest first. */
export const HistorySection = ({
  v,
  sweeps,
}: {
  readonly v: Vulnerability;
  readonly sweeps: ReadonlyArray<Sweep>;
}) => {
  const callout = fixedCallout(v, sweeps);
  const entries = history(v, sweeps);

  return (
    <>
      {callout === null ? null : (
        <div
          className="rounded-card border-hairline bg-surface-sunken flex flex-col gap-1 border px-3.5 py-3"
          data-testid="vulnerability-fixed-callout"
        >
          <p className="text-body text-text-strong">{callout.title}</p>
          <p className="text-caption text-text-subtle">{callout.why}</p>
        </div>
      )}
      <section
        className="flex flex-col gap-2"
        aria-label="History"
        data-testid="vulnerability-history"
      >
        <Kicker>History</Kicker>
        <ol className="flex flex-col gap-2.5">
          {entries.map((entry) => (
            <li key={entry.key} className="flex gap-3">
              <span
                className={cn("mt-[7px] size-[7px] shrink-0 rounded-full", MARKS[entry.kind])}
              />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex items-baseline gap-2">
                  <span className="text-body text-text-default min-w-0 flex-1 truncate">
                    {entry.title}
                  </span>
                  <Age at={entry.at} />
                </div>
                {entry.detail === "" ? null : (
                  <span className="text-caption text-text-subtle truncate">{entry.detail}</span>
                )}
              </div>
            </li>
          ))}
        </ol>
        {v.status === "fixed" ? (
          <p className="text-caption text-text-subtle">
            If a later sweep finds it again, it reopens and names that sweep.
          </p>
        ) : null}
      </section>
    </>
  );
};
