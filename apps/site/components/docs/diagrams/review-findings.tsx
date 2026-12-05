"use client";

import {
  Button,
  cn,
  KICKER,
  Kicker,
  PixelPolarisIcon,
  SEVERITIES,
  SEVERITY_LABELS,
  type Severity,
  SeverityBadge,
  SeverityGlyph,
  Tile,
} from "@polaris/ui";
import { useState } from "react";
import { InstrumentFigure } from "./instrument";

type Source = "rule" | "classifier" | "reviewer";

type Finding = {
  readonly id: string;
  readonly severity: Severity;
  readonly title: string;
  readonly path: string;
  readonly lines: string;
  readonly source: Source;
  readonly confidence: number;
  readonly reason: string;
};

/** Ranked as the app ranks them: Severity, then confidence. */
const FINDINGS: readonly Finding[] = [
  {
    id: "signature",
    severity: "critical",
    title: "The webhook handler no longer checks the signature",
    path: "api/webhooks/stripe.ts",
    lines: "41–48",
    source: "reviewer",
    confidence: 0.91,
    reason:
      "The change parses the body before it verifies the Stripe signature, and the early return on a bad signature is gone. Anyone who can reach the endpoint can mark an invoice as paid.",
  },
  {
    id: "retry",
    severity: "high",
    title: "The retry loop has no upper bound",
    path: "api/jobs/retry.ts",
    lines: "112",
    source: "classifier",
    confidence: 0.78,
    reason:
      "A job that always fails is retried forever. Each attempt holds a database connection, so one bad job can starve the pool.",
  },
  {
    id: "column",
    severity: "medium",
    title: "The migration drops a column that the API still reads",
    path: "db/migrations/0042_invoices.sql",
    lines: "7",
    source: "reviewer",
    confidence: 0.72,
    reason:
      "invoices.legacy_total is dropped here, but api/billing/invoice.ts still selects it. Deploy the code change first, or keep the column for one release.",
  },
  {
    id: "clock",
    severity: "low",
    title: "The test depends on the wall clock",
    path: "api/jobs/retry.test.ts",
    lines: "30",
    source: "reviewer",
    confidence: 0.44,
    reason:
      "The test sleeps for a real second and then checks the delay. It can fail on a slow machine. A fake timer would make it exact.",
  },
];

const FILES: readonly {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
}[] = [
  { path: "api/billing/invoice.ts", added: 12, removed: 4 },
  { path: "api/jobs/retry.test.ts", added: 28, removed: 0 },
  { path: "api/jobs/retry.ts", added: 19, removed: 7 },
  { path: "api/webhooks/stripe.ts", added: 9, removed: 15 },
  { path: "db/migrations/0042_invoices.sql", added: 6, removed: 0 },
];

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const provenance = (f: Finding) => `${f.source} · ${Math.round(f.confidence * 100)}%`;

/** Non-Critical findings under 50% confidence render dimmed; a Critical never is. */
const dimmed = (f: Finding) => f.severity !== "critical" && f.confidence < 0.5;

const CRITICAL_TINT =
  "bg-[color-mix(in_oklab,var(--color-severity-critical)_12%,transparent)] shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-severity-critical)_20%,transparent)]";

const SEVERITY_BORDER: Readonly<Record<Severity, string>> = {
  critical: "border-[color-mix(in_oklab,var(--color-severity-critical)_30%,transparent)]",
  high: "border-[color-mix(in_oklab,var(--color-severity-high)_22%,transparent)]",
  medium: "border-[color-mix(in_oklab,var(--color-severity-medium)_22%,transparent)]",
  low: "border-hairline",
};

/** One cell per Severity with its shape, label and count; Critical tinted while any is listed. */
function Readout() {
  return (
    <div className="bg-raised border-hairline grid grid-cols-2 gap-1 rounded-[12px] border p-1 @[26rem]:grid-cols-4">
      {SEVERITIES.map((severity) => {
        const n = FINDINGS.filter((f) => f.severity === severity).length;

        return (
          <div
            key={severity}
            className={cn(
              "flex min-w-0 flex-col gap-1.5 rounded-[9px] px-2 pt-2.5 pb-2",
              n > 0 && severity === "critical" && CRITICAL_TINT
            )}
            style={n > 0 ? { color: `var(--color-severity-${severity}-text)` } : undefined}
          >
            <span className={cn(KICKER, "flex items-center gap-1 text-current")}>
              <SeverityGlyph severity={severity} tone="text" />
              <span>{SEVERITY_LABELS[severity]}</span>
            </span>
            <span
              className={cn(
                "tabular text-[20px] leading-6 font-medium",
                severity === "critical" ? "text-current" : "text-text-strong"
              )}
            >
              {n}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function FindingRow({
  finding,
  selected,
  onSelect,
}: {
  readonly finding: Finding;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  return (
    <li
      className={cn(
        "flex flex-col rounded-[12px] border",
        selected
          ? cn("bg-raised gap-2.5 p-3", SEVERITY_BORDER[finding.severity])
          : "hover:bg-fill-hover border-transparent",
        dimmed(finding) && !selected && "opacity-(--opacity-dimmed)"
      )}
    >
      <button
        type="button"
        aria-expanded={selected}
        onClick={onSelect}
        className={cn(
          "flex cursor-default flex-col items-start gap-1.5 text-left @[26rem]:flex-row @[26rem]:gap-2.5",
          !selected && "px-3 py-2"
        )}
      >
        <span className="flex shrink-0 @[26rem]:w-20">
          <SeverityBadge severity={finding.severity} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            className={cn(
              "text-body",
              selected ? "text-text-strong font-medium" : "text-text-default"
            )}
          >
            {finding.title}
          </span>
          {selected ? null : (
            <span className="text-caption text-text-subtle break-words">
              {fileName(finding.path)} · {provenance(finding)}
            </span>
          )}
        </span>
      </button>
      {selected ? (
        <div className="flex flex-col gap-2 @[26rem]:pl-[5.625rem]">
          <p className="text-caption text-text-subtle leading-[17px]">{finding.reason}</p>
          <span className="text-text-default font-mono text-[11px] leading-4 break-all">
            {finding.path}:{finding.lines}
          </span>
          <span className="text-caption text-text-subtle">{provenance(finding)}</span>
        </div>
      ) : null}
    </li>
  );
}

function FileRows({
  current,
  onOpen,
}: {
  readonly current: string;
  readonly onOpen: (path: string) => void;
}) {
  return (
    <ul className="flex flex-col p-2">
      {FILES.map((file) => {
        const flagged = FINDINGS.find((f) => f.path === file.path);
        const on = file.path === current;

        return (
          <li key={file.path}>
            <button
              type="button"
              onClick={() => onOpen(file.path)}
              className={cn(
                "hover:bg-fill-hover flex min-h-7 w-full cursor-default items-center gap-2.5 rounded-[8px] px-2 py-1 text-left",
                on && "bg-fill-selected hover:bg-fill-selected"
              )}
            >
              <span
                aria-hidden="true"
                className="border-text-faint size-3.5 shrink-0 rounded-[4px] border"
              />
              <span
                className={cn(
                  "text-caption min-w-0 flex-1 font-mono break-all",
                  on ? "text-text-strong" : "text-text-default"
                )}
              >
                {file.path}
              </span>
              <span className="text-caption text-diff-added-text shrink-0 font-mono">
                +{file.added}
              </span>
              <span className="text-caption text-diff-removed-text shrink-0 font-mono">
                {file.removed > 0 ? `−${file.removed}` : ""}
              </span>
              <span className="flex w-2 shrink-0 justify-center">
                {flagged ? <SeverityGlyph severity={flagged.severity} tone="text" /> : null}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Review's risk summary and file list: pick a finding to see its place and its reason. */
export function ReviewFindings() {
  const [selected, setSelected] = useState<string>("signature");
  const finding = FINDINGS.find((f) => f.id === selected);
  const critical = FINDINGS.filter((f) => f.severity === "critical").length;

  const openFile = (path: string) => {
    const hit = FINDINGS.find((f) => f.path === path);

    if (hit) setSelected(hit.id);
  };

  return (
    <InstrumentFigure
      label="A risk summary: findings ranked by severity, and the files they point to"
      header={{
        mark: (
          <Tile hue="starlight" size={20}>
            <PixelPolarisIcon size={12} />
          </Tile>
        ),
        title: "Risk summary",
        state: "reviewed at 3f9c2a1",
      }}
      wells={[
        <div key="findings" className="@container flex flex-col gap-2 p-2">
          <Readout />
          <ul className="flex flex-col gap-0.5">
            {FINDINGS.flatMap((f, i) => {
              const row = (
                <FindingRow
                  key={f.id}
                  finding={f}
                  selected={f.id === selected}
                  onSelect={() => setSelected(f.id === selected ? "" : f.id)}
                />
              );

              const turn = i > 0 && FINDINGS[i - 1]?.severity !== f.severity;

              return turn
                ? [
                    <li
                      key={`rule-${f.id}`}
                      aria-hidden="true"
                      className="bg-hairline mx-3 my-1 h-px"
                    />,
                    row,
                  ]
                : [row];
            })}
          </ul>
        </div>,
        <div key="files" className="flex flex-col">
          <div className="flex items-center justify-between gap-2 px-4 pt-3">
            <Kicker parts={["files", FILES.length]} />
            <span className="text-caption text-text-subtle">
              {finding ? `${fileName(finding.path)}:${finding.lines}` : "pick a finding"}
            </span>
          </div>
          <FileRows current={finding?.path ?? ""} onOpen={openFile} />
        </div>,
      ]}
      footer={{
        status: `${FINDINGS.length} findings`,
        action: (
          <Button size="sm" variant="primary" disabled>
            Accept paused · {critical} critical
          </Button>
        ),
      }}
    />
  );
}
