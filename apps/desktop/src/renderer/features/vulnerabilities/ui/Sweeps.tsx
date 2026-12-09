/**
 * The Sweeps tab (Paper V3): newest first, each with its runner, what it found and a coverage
 * meter; the detail shows the coverage bar, what it found as it rated them, and what it did not
 * check. Coverage is neutral: no signal colour says good or bad.
 */
import type { SessionId, Sweep, SweepId, Vulnerability } from "@polaris/protocol";
import { cn, SEVERITY_LABELS, SeverityBadge } from "@polaris/ui";
import { useState } from "react";
import { locationLabel, sweepLabel } from "../model/copy.ts";
import {
  type CoverageParts,
  coverageParts,
  coverageShares,
  coverageShort,
  coverageSummary,
  foundBy,
} from "../model/coverage.ts";
import { Age, Kicker, Runner } from "./bits.tsx";
import { PreExistingLabel } from "./PreExistingLabel.tsx";
import { VirtualRows } from "./VirtualRows.tsx";

/** How many clean entries show before "n more". */
const CLEAN_SHOWN = 6;

/** Not-checked parts shown before "n more"; an imported report can list thousands. */
const NOT_CHECKED_SHOWN = 24;

/** Found records listed in the detail; the rest open as the Vulnerabilities list, by this Sweep. */
const FOUND_SHOWN = 50;

const SEGMENTS = [
  { part: "clean", label: "Checked, found nothing", fill: "bg-text-subtle" },
  { part: "found", label: "Checked, found", fill: "bg-text-strong" },
  { part: "notChecked", label: "Not checked", fill: "bg-fill-selected" },
] as const satisfies ReadonlyArray<{
  readonly part: keyof CoverageParts;
  readonly label: string;
  readonly fill: string;
}>;

const Bar = ({
  parts,
  className,
}: {
  readonly parts: CoverageParts;
  readonly className?: string;
}) => {
  const shares = coverageShares(parts);

  return (
    <div
      role="img"
      aria-label={coverageSummary(parts)}
      className={cn("bg-fill-selected flex h-1.5 overflow-hidden rounded-full", className)}
    >
      {SEGMENTS.map((s) => (
        <span key={s.part} className={s.fill} style={{ width: `${shares[s.part]}%` }} />
      ))}
    </div>
  );
};

const SweepRow = ({
  sweep,
  selected,
  onOpen,
}: {
  readonly sweep: Sweep;
  readonly selected: boolean;
  readonly onOpen: () => void;
}) => {
  const parts = coverageParts(sweep);

  return (
    <button
      type="button"
      aria-current={selected ? "true" : undefined}
      data-testid="sweep-row"
      onClick={onOpen}
      className={cn(
        "hover:bg-fill-hover focus-visible:ring-starlight flex w-full cursor-default items-center gap-3 rounded-[10px] border border-transparent px-2.5 py-gap text-left outline-none focus-visible:ring-2",
        selected && "bg-fill-selected border-hairline"
      )}
    >
      <span className="text-micro text-text-subtle w-6 shrink-0 font-mono">
        {sweepLabel(sweep.id)}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-body text-text-strong truncate">{sweep.scope}</span>
        <span className="flex min-w-0 items-center gap-1.5">
          <Runner harness={sweep.harness} model={sweep.model} />
          <span className="text-caption text-text-subtle shrink-0">
            · {sweep.found.length === 0 ? "nothing found" : `${sweep.found.length} found`}
          </span>
        </span>
      </span>
      <span className="flex w-[120px] shrink-0 flex-col gap-1">
        {parts === null ? (
          <span className="text-caption text-text-subtle">running</span>
        ) : (
          <>
            <Bar parts={parts} />
            <span className="text-micro text-text-subtle tabular truncate">
              {coverageShort(parts)}
            </span>
          </>
        )}
      </span>
      <Age at={sweep.endedAt ?? sweep.startedAt} />
    </button>
  );
};

const sweepKey = (s: Sweep) => s.id;

const sweepId = (s: Sweep) => s.id;

const SWEEP_ESTIMATE = 56;

export const SweepList = ({
  sweeps,
  openId,
  onOpen,
}: {
  readonly sweeps: ReadonlyArray<Sweep>;
  readonly openId: SweepId | null;
  readonly onOpen: (id: SweepId) => void;
}) =>
  sweeps.length === 0 ? (
    <p className="text-caption text-text-subtle px-4 py-3.5" data-testid="sweeps-list">
      No sweeps match these filters.
    </p>
  ) : (
    <VirtualRows
      rows={sweeps}
      keyOf={sweepKey}
      idOf={sweepId}
      estimate={() => SWEEP_ESTIMATE}
      render={(s) => <SweepRow sweep={s} selected={s.id === openId} onOpen={() => onOpen(s.id)} />}
      openId={openId}
      onOpen={onOpen}
      label="Sweeps"
      testId="sweeps-list"
    />
  );

const Coverage = ({ parts }: { readonly parts: CoverageParts }) => (
  <section className="flex flex-col gap-2" aria-label="Coverage" data-testid="sweep-coverage">
    <Kicker
      trailing={<span className="text-caption text-text-subtle">{coverageSummary(parts)}</span>}
    >
      Coverage · {parts.clean + parts.found + parts.notChecked} parts
    </Kicker>
    <Bar parts={parts} className="h-2" />
    <ul className="text-caption text-text-subtle flex flex-wrap gap-x-4 gap-y-1">
      {SEGMENTS.map((s) => (
        <li key={s.part} className="flex items-center gap-1.5">
          <span aria-hidden="true" className={cn("size-2 rounded-[2px]", s.fill)} />
          {s.label} · {parts[s.part]}
        </li>
      ))}
    </ul>
  </section>
);

/** The Sweep whose Severity the record shows. */
const higherBy = (v: Vulnerability) => {
  const credit = v.credits.find((c) => c.severity === v.severity);

  return credit === undefined ? "another sweep" : sweepLabel(credit.sweepId);
};

const Found = ({
  sweep,
  vulnerabilities,
  onOpenVulnerability,
  onShowFound,
}: {
  readonly sweep: Sweep;
  readonly vulnerabilities: ReadonlyArray<Vulnerability>;
  readonly onOpenVulnerability: (v: Vulnerability) => void;
  readonly onShowFound: (sweep: Sweep) => void;
}) => {
  const found = foundBy(sweep.id, vulnerabilities);
  const more = found.length - FOUND_SHOWN;

  if (found.length === 0) return null;

  return (
    <section className="flex flex-col gap-1" aria-label="Found">
      <Kicker
        trailing={
          <span className="text-caption text-text-subtle shrink-0">
            As {sweepLabel(sweep.id)} rated them
          </span>
        }
      >
        Found · {found.length}
      </Kicker>
      <ul className="flex flex-col">
        {found.slice(0, FOUND_SHOWN).map(({ vulnerability: v, severity }) => (
          <li key={v.id} className="flex h-8 items-center gap-3">
            <span className="flex w-[78px] shrink-0">
              <SeverityBadge severity={severity} />
            </span>
            <button
              type="button"
              onClick={() => onOpenVulnerability(v)}
              className="text-body text-text-default hover:text-text-strong flex min-w-0 flex-1 cursor-default items-center gap-2 text-left"
            >
              <span className="min-w-0 truncate" title={v.title}>
                {v.title}
              </span>
              {v.preExisting === true ? <PreExistingLabel /> : null}
              {v.severity === severity ? null : (
                <span className="text-caption text-text-subtle min-w-0 truncate">
                  · {higherBy(v)} rated it {SEVERITY_LABELS[v.severity]}
                </span>
              )}
            </button>
            <span className="text-micro text-text-subtle shrink-0 font-mono">
              {v.locations[0] === undefined ? "" : locationLabel(v.locations[0]).split("/").at(-1)}
            </span>
          </li>
        ))}
      </ul>
      {more <= 0 ? null : (
        <button
          type="button"
          onClick={() => onShowFound(sweep)}
          className="text-caption text-text-subtle hover:text-text-default cursor-default self-start"
        >
          {more} more · open as a list
        </button>
      )}
    </section>
  );
};

const PathList = ({
  title,
  paths,
  limit,
}: {
  readonly title: string;
  readonly paths: ReadonlyArray<string>;
  readonly limit: number | null;
}) => {
  const [all, setAll] = useState(false);
  const shown = all || limit === null ? paths : paths.slice(0, limit);

  if (paths.length === 0) return null;

  return (
    <section className="flex flex-col gap-1" aria-label={title}>
      <Kicker>
        {title} · {paths.length}
      </Kicker>
      <p className="text-code-inline text-text-default flex flex-wrap gap-x-3 gap-y-1 font-mono">
        {shown.map((p) => (
          <span key={p}>{p}</span>
        ))}
        {shown.length < paths.length ? (
          <button
            type="button"
            onClick={() => setAll(true)}
            className="text-caption text-text-default hover:text-text-strong cursor-default font-sans"
          >
            {paths.length - shown.length} more
          </button>
        ) : null}
      </p>
    </section>
  );
};

export const SweepDetail = ({
  sweep,
  vulnerabilities,
  sessionTitle,
  onOpenSession,
  onOpenVulnerability,
  onShowFound,
}: {
  readonly sweep: Sweep;
  readonly vulnerabilities: ReadonlyArray<Vulnerability>;
  readonly sessionTitle: string | null;
  readonly onOpenSession: (sessionId: SessionId) => void;
  readonly onOpenVulnerability: (v: Vulnerability) => void;
  readonly onShowFound: (sweep: Sweep) => void;
}) => {
  const parts = coverageParts(sweep);

  return (
    <article
      aria-label={sweep.scope}
      data-testid="sweep-detail"
      className="gap-section py-panel flex min-h-0 flex-1 flex-col overflow-y-auto px-[calc(var(--spacing-panel)+4px)]"
    >
      <header className="flex flex-col gap-2">
        <p className="text-caption text-text-subtle flex items-center gap-2">
          <span className="font-mono">{sweepLabel(sweep.id)}</span>
          {sweep.endedAt === null ? "Running" : "Done"}
          <Age at={sweep.endedAt ?? sweep.startedAt} />
        </p>
        <h2 className="text-title text-text-strong">{sweep.scope}</h2>
        <div className="flex items-center gap-3">
          <span className="text-body text-text-default min-w-0 truncate">
            {sessionTitle ?? "Its agent session"}
          </span>
          <Runner harness={sweep.harness} model={sweep.model} />
          {sweep.sessionId === null ? null : (
            <button
              type="button"
              onClick={() => sweep.sessionId !== null && onOpenSession(sweep.sessionId)}
              className="text-caption text-text-subtle hover:text-text-default ml-auto cursor-default"
            >
              Open session
            </button>
          )}
        </div>
      </header>
      {parts === null ? (
        <p className="text-body text-text-subtle">
          It reports what it checked and what it didn’t when it finishes.
        </p>
      ) : (
        <Coverage parts={parts} />
      )}
      <Found
        sweep={sweep}
        vulnerabilities={vulnerabilities}
        onOpenVulnerability={onOpenVulnerability}
        onShowFound={onShowFound}
      />
      <PathList
        title="Not checked"
        paths={sweep.coverage?.notChecked ?? []}
        limit={NOT_CHECKED_SHOWN}
      />
      <PathList
        title="Checked, found nothing"
        paths={sweep.coverage?.clean ?? []}
        limit={CLEAN_SHOWN}
      />
    </article>
  );
};
