"use client";

import { cn, Kicker, SegmentedControl, type Severity, SeverityBadge } from "@polaris/ui";
import { useState } from "react";
import { InstrumentFigure } from "./instrument";

type Harness = "claude" | "codex";

type SweepRow = {
  readonly id: string;
  readonly scope: string;
  readonly harness: Harness;
  readonly model: string;
  readonly clean: number;
  readonly found: readonly string[];
  readonly notChecked: readonly string[];
};

type Credit = { readonly sweep: string; readonly severity: Severity };

type Vuln = {
  readonly id: string;
  readonly severity: Severity;
  readonly title: string;
  readonly location: string;
  readonly evidence: "Proved" | "Reasoned";
  readonly credits: readonly Credit[];
  readonly description: string;
  readonly fix?: { readonly title: string; readonly harness: Harness; readonly model: string };
  readonly proposal?: { readonly by: string; readonly reason: string };
};

const SWEEPS: readonly SweepRow[] = [
  {
    id: "S5",
    scope: "Uploads, second look",
    harness: "codex",
    model: "gpt-6.1",
    clean: 9,
    found: ["V-7", "V-3"],
    notChecked: ["api/uploads/resize.ts"],
  },
  {
    id: "S3",
    scope: "Config and debug routes",
    harness: "claude",
    model: "claude-sonnet-5-5",
    clean: 6,
    found: ["V-6"],
    notChecked: [],
  },
  {
    id: "S2",
    scope: "Authorization and uploads",
    harness: "claude",
    model: "claude-opus-5-5",
    clean: 14,
    found: ["V-2", "V-4", "V-7"],
    notChecked: ["api/billing/", "api/webhooks/"],
  },
  {
    id: "S1",
    scope: "Sign-in and sessions",
    harness: "claude",
    model: "claude-opus-5-5",
    clean: 11,
    found: ["V-3"],
    notChecked: ["auth/oauth/"],
  },
];

const RECORDS: readonly Vuln[] = [
  {
    id: "V-7",
    severity: "critical",
    title: "Uploaded HTML is served inline on the app's origin",
    location: "api/uploads/serve.ts:48",
    evidence: "Proved",
    credits: [
      { sweep: "S2", severity: "high" },
      { sweep: "S5", severity: "critical" },
    ],
    description:
      "Anyone with a share link can upload an .html file. The file route sends it back with the uploader's content type and no attachment header, so its script runs in the app's origin.",
    fix: { title: "Fix: send uploads as attachments", harness: "codex", model: "gpt-6.1" },
  },
  {
    id: "V-2",
    severity: "critical",
    title: "Shared links use ids anyone can guess",
    location: "api/share/links.ts:31",
    evidence: "Proved",
    credits: [{ sweep: "S2", severity: "critical" }],
    description:
      "Share ids count up from 1. A signed-out request for the next id returns another user's parcel.",
  },
  {
    id: "V-4",
    severity: "high",
    title: "Admin export skips the organization check",
    location: "api/admin/export.ts:19",
    evidence: "Proved",
    credits: [{ sweep: "S2", severity: "high" }],
    description:
      "An admin of one organization can export another organization's parcels by changing the id in the URL.",
  },
  {
    id: "V-3",
    severity: "medium",
    title: "Sign-in has no rate limit",
    location: "auth/login.ts:12",
    evidence: "Reasoned",
    credits: [
      { sweep: "S1", severity: "medium" },
      { sweep: "S5", severity: "medium" },
    ],
    description:
      "Nothing limits failed sign-ins per account or per address, so a password can be guessed without a delay.",
  },
  {
    id: "V-6",
    severity: "medium",
    title: "Debug route is mounted outside tests",
    location: "api/debug.ts:5",
    evidence: "Reasoned",
    credits: [{ sweep: "S3", severity: "medium" }],
    description:
      "The debug route is registered in every environment and lists the server's settings.",
    proposal: { by: "S3", reason: "Used in tests" },
  },
];

const HUE: Readonly<Record<Harness, string>> = {
  claude: "var(--color-harness-claude-code)",
  codex: "var(--color-harness-codex)",
};

const SEVERITY_WORD: Readonly<Record<Severity, string>> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
};

const sweepOf = (id: string) => SWEEPS.find((s) => s.id === id);

function Runner({ harness, model }: { readonly harness: Harness; readonly model: string }) {
  return (
    <span className="text-caption text-text-subtle flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-[2px]"
        style={{ background: HUE[harness] }}
      />
      <span className="break-all">
        {harness} · {model}
      </span>
    </span>
  );
}

const ROW =
  "flex w-full cursor-default items-start gap-2.5 rounded-[10px] border px-2.5 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-starlight";

function RecordRow({
  v,
  on,
  onPick,
}: {
  readonly v: Vuln;
  readonly on: boolean;
  readonly onPick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-pressed={on}
        onClick={onPick}
        className={cn(
          ROW,
          on ? "bg-fill-selected border-hairline" : "hover:bg-fill-hover border-transparent"
        )}
      >
        <span className="flex w-[78px] shrink-0 pt-px">
          <SeverityBadge severity={v.severity} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-body text-text-strong">{v.title}</span>
          <span className="text-caption text-text-subtle flex flex-wrap gap-x-1.5">
            <span className="font-mono break-all">{v.location}</span>
            <span aria-hidden="true">·</span>
            <span>{v.evidence}</span>
            <span aria-hidden="true">·</span>
            <span>{v.credits.map((c) => c.sweep).join(" + ")}</span>
            {v.proposal === undefined ? null : (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-text-default">Dismissal proposed</span>
              </>
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

function FoundBy({ v }: { readonly v: Vuln }) {
  const severities = new Set(v.credits.map((c) => c.severity));
  const two = v.credits.length === 2;

  return (
    <section className="flex flex-col gap-1.5" aria-label="Found by">
      <Kicker>{two ? "Found by both · 2 sweeps, 2 models" : "Found by one sweep"}</Kicker>
      <ul className="flex flex-col gap-1.5">
        {v.credits.map((credit) => {
          const sweep = sweepOf(credit.sweep);

          return (
            <li key={credit.sweep} className="flex items-start gap-3">
              <span className="text-text-subtle w-6 shrink-0 pt-0.5 font-mono text-[11px]">
                {credit.sweep}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-body text-text-default">{sweep?.scope}</span>
                {sweep === undefined ? null : (
                  <Runner harness={sweep.harness} model={sweep.model} />
                )}
              </span>
              <SeverityBadge severity={credit.severity} />
            </li>
          );
        })}
      </ul>
      {severities.size > 1 ? (
        <p className="text-caption text-text-subtle">
          The sweeps disagree:{" "}
          {v.credits.map((c) => `${c.sweep} rated it ${SEVERITY_WORD[c.severity]}`).join(", ")}. It
          shows the highest, {SEVERITY_WORD[v.severity]}.
        </p>
      ) : null}
    </section>
  );
}

function RecordDetail({ v }: { readonly v: Vuln }) {
  return (
    <div aria-live="polite" className="flex flex-col gap-4 px-4 py-3.5">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <SeverityBadge severity={v.severity} />
          <span className="text-caption text-text-default border-hairline rounded-[6px] border px-1.5">
            {v.evidence}
          </span>
          <span className="text-caption text-text-default border-hairline rounded-[6px] border px-1.5">
            Open
          </span>
          <span className="text-text-subtle ml-auto font-mono text-[11px]">{v.id}</span>
        </div>
        <p className="text-label text-text-strong">{v.title}</p>
        <p className="text-body text-text-default">{v.description}</p>
      </header>
      <FoundBy v={v} />
      {v.fix === undefined ? null : (
        <section className="flex flex-col gap-1.5" aria-label="Fix">
          <Kicker>Fix</Kicker>
          <p className="text-body text-text-default">{v.fix.title}</p>
          <p className="text-caption text-text-subtle">
            It becomes Fixed only once a later sweep, on a harness or model other than{" "}
            {v.fix.harness} · {v.fix.model}, no longer finds it.
          </p>
        </section>
      )}
      {v.proposal === undefined ? null : (
        <section
          className="bg-raised border-hairline flex flex-col gap-1 rounded-[10px] border p-3"
          aria-label="Proposed dismissal"
        >
          <p className="text-body text-text-strong">
            {v.proposal.by} proposes dismissing it as {v.proposal.reason}
          </p>
          <p className="text-caption text-text-subtle">
            You decide, or the lead of a constellation whose sweep found it: accept the reason, pick
            another, or leave it Open.
          </p>
        </section>
      )}
    </div>
  );
}

const SEGMENTS = [
  { part: "clean", label: "Checked, found nothing", fill: "bg-text-subtle" },
  { part: "found", label: "Checked, found", fill: "bg-text-strong" },
  { part: "notChecked", label: "Not checked", fill: "bg-fill-selected" },
] as const;

function SweepDetail({ s }: { readonly s: SweepRow }) {
  const parts = { clean: s.clean, found: s.found.length, notChecked: s.notChecked.length };
  const total = parts.clean + parts.found + parts.notChecked;

  return (
    <div aria-live="polite" className="flex flex-col gap-4 px-4 py-3.5">
      <header className="flex flex-col gap-1">
        <p className="text-label text-text-strong">{s.scope}</p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-caption text-text-subtle">Done · {s.id}</span>
          <Runner harness={s.harness} model={s.model} />
        </div>
      </header>
      <section className="flex flex-col gap-2" aria-label="Coverage">
        <Kicker>Coverage · {total} parts</Kicker>
        <div aria-hidden="true" className="flex h-2 gap-[2px] overflow-hidden rounded-full">
          {SEGMENTS.map((seg) => (
            <span
              key={seg.part}
              className={seg.fill}
              style={{ width: `${(parts[seg.part] / total) * 100}%` }}
            />
          ))}
        </div>
        <ul className="flex flex-wrap gap-x-4 gap-y-1">
          {SEGMENTS.map((seg) => (
            <li key={seg.part} className="text-caption text-text-subtle flex items-center gap-1.5">
              <span aria-hidden="true" className={cn("size-2 rounded-[2px]", seg.fill)} />
              {seg.label} · {parts[seg.part]}
            </li>
          ))}
        </ul>
      </section>
      <section className="flex flex-col gap-1.5" aria-label="Found">
        <Kicker>
          Found · {s.found.length} · as {s.id} rated them
        </Kicker>
        <ul className="flex flex-col gap-1">
          {s.found.map((id) => {
            const v = RECORDS.find((r) => r.id === id);
            const credit = v?.credits.find((c) => c.sweep === s.id);

            return v === undefined || credit === undefined ? null : (
              <li key={id} className="flex items-start gap-2.5">
                <span className="flex w-[78px] shrink-0">
                  <SeverityBadge severity={credit.severity} />
                </span>
                <span className="text-body text-text-default">{v.title}</span>
              </li>
            );
          })}
        </ul>
      </section>
      {s.notChecked.length === 0 ? null : (
        <section className="flex flex-col gap-1" aria-label="Not checked">
          <Kicker>Not checked · {s.notChecked.length}</Kicker>
          <p className="text-caption text-text-default font-mono break-all">
            {s.notChecked.join("  ")}
          </p>
        </section>
      )}
    </div>
  );
}

function SweepList({
  open,
  onPick,
}: {
  readonly open: string;
  readonly onPick: (id: string) => void;
}) {
  return (
    <ul className="flex flex-col gap-0.5 p-2">
      {SWEEPS.map((s) => {
        const checked = s.clean + s.found.length;

        return (
          <li key={s.id}>
            <button
              type="button"
              aria-pressed={s.id === open}
              onClick={() => onPick(s.id)}
              className={cn(
                ROW,
                s.id === open
                  ? "bg-fill-selected border-hairline"
                  : "hover:bg-fill-hover border-transparent"
              )}
            >
              <span className="text-text-subtle w-6 shrink-0 pt-0.5 font-mono text-[11px]">
                {s.id}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-body text-text-strong">{s.scope}</span>
                <Runner harness={s.harness} model={s.model} />
                <span className="text-caption text-text-subtle">
                  <span>
                    {checked} of {checked + s.notChecked.length} checked
                  </span>
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

type Tab = "vulnerabilities" | "sweeps";

/** The Vulnerabilities view of one workspace: the ranked list beside a record, or the Sweeps tab. */
export function VulnerabilitiesView() {
  const [tab, setTab] = useState<Tab>("vulnerabilities");
  const [record, setRecord] = useState("V-7");
  const [sweep, setSweep] = useState("S5");
  // SAFETY: both ids are picked from the lists above, and the defaults are in them.
  const v = RECORDS.find((r) => r.id === record) as Vuln;
  // SAFETY: as above.
  const s = SWEEPS.find((x) => x.id === sweep) as SweepRow;

  return (
    <InstrumentFigure
      label="The Vulnerabilities view: a workspace's open vulnerabilities, ranked, and its sweeps"
      header={{
        title: "parcelbox",
        state: tab === "vulnerabilities" ? `${RECORDS.length} open` : `${SWEEPS.length} sweeps`,
        control: (
          <SegmentedControl<Tab>
            aria-label="Vulnerabilities or sweeps"
            value={tab}
            onValueChange={setTab}
            options={[
              { value: "vulnerabilities", label: "Vulnerabilities" },
              { value: "sweeps", label: "Sweeps" },
            ]}
          />
        ),
      }}
      columns
      wells={
        tab === "vulnerabilities"
          ? [
              <div key="list" className="flex flex-col gap-1 p-2">
                <div className="px-2.5 pt-1">
                  <Kicker>Open · ranked by severity, then evidence</Kicker>
                </div>
                <ul className="flex flex-col gap-0.5">
                  {RECORDS.map((r) => (
                    <RecordRow
                      key={r.id}
                      v={r}
                      on={r.id === record}
                      onPick={() => setRecord(r.id)}
                    />
                  ))}
                </ul>
                <p className="text-caption text-text-subtle px-2.5 pt-1">
                  1 fixed and 1 dismissed are hidden by the status filter.
                </p>
              </div>,
              <RecordDetail key="detail" v={v} />,
            ]
          : [
              <SweepList key="list" open={sweep} onPick={setSweep} />,
              <SweepDetail key="detail" s={s} />,
            ]
      }
      footer={{ status: "localhost · all branches" }}
    />
  );
}
