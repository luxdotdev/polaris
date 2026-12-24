/**
 * A Vulnerability's history (Paper V4): who found it, the fixes recorded, and each later Sweep
 * that no longer found it, saying whether that re-check counted and why (`checkFix`).
 */
import {
  checkFix,
  DISMISSAL_REASON_LABELS,
  type FixCheck,
  type Sweep,
  type Vulnerability,
  type VulnerabilityFix,
} from "@polaris/protocol";
import { Match } from "effect";
import { dismisserOf, runnerLabel, sweepLabel } from "./copy.ts";

export interface HistoryEntry {
  readonly key: string;
  readonly at: string;
  readonly title: string;
  /** The runner, then what it adds. */
  readonly detail: string;
  /** What the entry did: found it, fixed it, a re-check that counted, one that didn't. */
  readonly kind: "found" | "fix" | "counted" | "not-counted" | "dismissed" | "reopened";
}

/** A Lead's dismissal the user reopened, kept on `lastLeadDismissal` (ADR 0146). */
const reopenedLead = (v: Vulnerability): HistoryEntry[] => {
  const last = v.lastLeadDismissal;

  if (last === undefined || last.reopenedAt === null) return [];
  const { harness, model } = last.dismissal.lead;

  return [
    {
      key: "lead-dismissed",
      at: last.at,
      title: `Dismissed as ${DISMISSAL_REASON_LABELS[last.reason]} by the lead`,
      detail: [runnerLabel(harness, model), last.note].filter((s) => s !== "").join(" · "),
      kind: "dismissed",
    },
    {
      key: "lead-reopened",
      at: last.reopenedAt,
      title: "Reopened by you",
      detail: "",
      kind: "reopened",
    },
  ];
};

const fixRunner = (fix: Pick<VulnerabilityFix, "harness" | "model">) =>
  runnerLabel(fix.harness, fix.model);

/** Why a Sweep that no longer found it didn't make it Fixed. */
const whyNot = (check: FixCheck, sweep: Sweep, fixes: ReadonlyArray<VulnerabilityFix>): string => {
  const runner = runnerLabel(sweep.harness, sweep.model);
  const fix = fixes.at(-1);

  return Match.value(check).pipe(
    Match.when("same-harness-and-model", () => `${runner}, the same model as the fix`),
    Match.when("unknown-model", () =>
      `${runner}; its model can't be told apart from the fix's ${fix === undefined ? "" : fixRunner(fix)}`.trimEnd()
    ),
    Match.when("same-chain", () => `${runner}; its session isn't independent of the fix's`),
    Match.when("not-later", () => `${runner}; it started before the fix`),
    Match.when("no-fix", () => `${runner}; no fix was recorded`),
    Match.orElse(() => runner)
  );
};

const sweepEntries = (v: Vulnerability, sweeps: ReadonlyArray<Sweep>): HistoryEntry[] =>
  sweeps.flatMap((sweep): HistoryEntry[] => {
    if (!sweep.noLongerFound.includes(v.id) || sweep.endedAt === null) return [];
    const label = sweepLabel(sweep.id);

    // What the Daemon decided then: an earlier confirmation still counted, even if it later reopened.
    if (sweep.fixed.includes(v.id))
      return [
        {
          key: `fixed-${sweep.id}`,
          at: sweep.endedAt,
          title: `${label} no longer finds it · Fixed`,
          detail: `${runnerLabel(sweep.harness, sweep.model)} · ${sweep.scope}`,
          kind: "counted",
        },
      ];

    return [
      {
        key: `recheck-${sweep.id}`,
        at: sweep.endedAt,
        title: `${label} no longer finds it · doesn't count`,
        detail: whyNot(checkFix(v, sweep), sweep, v.fixes),
        kind: "not-counted",
      },
    ];
  });

/** Oldest first. */
export const history = (
  v: Vulnerability,
  sweeps: ReadonlyArray<Sweep>
): ReadonlyArray<HistoryEntry> => {
  const found = v.credits.map((credit): HistoryEntry => {
    const sweep = sweeps.find((s) => s.id === credit.sweepId);

    return {
      key: `found-${credit.sweepId}`,
      at: credit.at,
      title: `Found by ${sweepLabel(credit.sweepId)}${sweep === undefined ? "" : ` · ${sweep.scope}`}`,
      detail: sweep === undefined ? "" : runnerLabel(sweep.harness, sweep.model),
      kind: "found",
    };
  });

  const fixes = v.fixes.map((fix, i): HistoryEntry => ({
    key: `fix-${i}`,
    at: fix.at,
    title: fix.note === null ? "Fix recorded" : `Fix recorded · ${fix.note}`,
    detail: [fixRunner(fix), fix.commit === null ? "no commit yet" : fix.commit.slice(0, 7)].join(
      " · "
    ),
    kind: "fix",
  }));

  const dismissal: HistoryEntry[] =
    v.dismissal === null
      ? []
      : [
          {
            key: "dismissed",
            at: v.dismissal.at,
            title: `Dismissed as ${DISMISSAL_REASON_LABELS[v.dismissal.reason]} ${dismisserOf(v.dismissal)}`,
            detail: v.dismissal.note ?? "",
            kind: "dismissed",
          },
        ];

  return [
    ...found,
    ...fixes,
    ...sweepEntries(v, sweeps),
    ...reopenedLead(v),
    ...dismissal,
  ].toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));
};

/** Fixed's callout: which Sweep confirmed it and why its re-check counts. */
export const fixedCallout = (v: Vulnerability, sweeps: ReadonlyArray<Sweep>) => {
  const sweep = sweeps.find((s) => s.id === v.fixedBy);

  if (v.status !== "fixed" || sweep === undefined) return null;
  const fix = v.fixes.at(-1);
  const runner = runnerLabel(sweep.harness, sweep.model);

  const why =
    fix === undefined
      ? `${sweepLabel(sweep.id)} ran on ${runner}.`
      : sweep.harness === fix.harness
        ? `${sweepLabel(sweep.id)} ran on ${runner}, a different model from the fix's ${fixRunner(fix)}, so its re-check counts.`
        : `${sweepLabel(sweep.id)} ran on ${runner}, a different harness from the fix's ${fixRunner(fix)}, so its re-check counts.`;

  return { title: `Fixed: ${sweepLabel(sweep.id)} no longer finds it`, why };
};

/** An Open one with a standing fix: what would make it Fixed. */
export const waitingLine = (fix: Pick<VulnerabilityFix, "harness" | "model">) =>
  `It becomes Fixed only once a later sweep, on a harness or model other than ${fixRunner(fix)}, no longer finds it.`;
