/**
 * Settings → General → Product telemetry (ENG-1384; Paper T1/T1L; DESIGN.md, Product telemetry):
 * where reports go, the three tiers for every Host, the last report, Installation IDs, and what is
 * never sent. Opening it releases the notice's hold (ADR 0142).
 */
import {
  SettingsButton,
  SettingsCard,
  SettingsGrid,
  SettingsHostRow,
  SettingsPage,
  SettingsToggleRow,
  SettingsWell,
  ServerIcon,
  useSettingsConfirm,
} from "@polaris/ui";
import { useEffect, useRef, useState } from "react";
import { hasClientCapability, polaris } from "../../bridge.ts";
import { writeClipboard } from "../../clipboard.ts";
import { sectionInfo } from "../model/sections.ts";
import { useSettings } from "../store.ts";
import { useUpdates } from "../updates/store.ts";
import { resetInstallationIds, useClientTelemetry, useTelemetryHosts } from "./data.ts";
import { hourLabel, hourRange } from "./format.ts";
import { useConsentAction } from "./hostSync.ts";
import {
  effectiveTiers,
  hostNode,
  idRows,
  type LastReportView,
  lastReportView,
  reportedRails,
  resettable,
  type TelemetryHost,
  type TelemetryTier,
  tiersAside,
  whereAside,
  whereStatus,
} from "./model.ts";
import { WhereItGoes } from "./WhereItGoes.tsx";

/** The docs table generated from the Report schema (ADR 0142, Schema only). */
export const EVERY_METRIC_URL = "https://polaris.lux.dev/docs/product-telemetry#every-metric";

const TIERS: ReadonlyArray<{
  readonly tier: TelemetryTier;
  readonly title: string;
  readonly caption: string;
}> = [
  {
    tier: "usageMetrics",
    title: "Usage metrics",
    caption:
      "Which views and models you use, how fast turns stream, how much memory Polaris takes.",
  },
  {
    tier: "crashReports",
    title: "Crash reports",
    caption: "Where Polaris’s own code failed, with paths and messages removed.",
  },
  {
    tier: "cpuProfiles",
    title: "CPU profiles",
    caption:
      "At most one a day, when Polaris runs slower than its budget. Off on Stable, on for Nightly.",
  },
];

const NEVER_SENT = [
  "Prompts, replies and tool output",
  "Repo, branch, workspace and host names",
  "Code, diffs and file contents",
  "Error messages (only the kind of error)",
  "File paths and URLs",
  "Your account, email or IP address",
];

const useChannel = () => useUpdates((s) => s.view?.channel ?? "stable");

const WhatsSent = () => {
  const settings = useSettings((s) => s.productTelemetry);
  const channel = useChannel();
  const tiers = effectiveTiers(settings, channel);
  const act = useConsentAction();

  return (
    <SettingsCard
      title="What's sent"
      aside={tiersAside(settings, channel)}
      status="Applies to every host you connect. DO_NOT_TRACK or POLARIS_TELEMETRY=0 on a host turns all three off there."
      action={
        <SettingsButton
          onClick={() => void polaris().request("shell.openExternal", { url: EVERY_METRIC_URL })}
        >
          Every metric
        </SettingsButton>
      }
    >
      <SettingsWell>
        {TIERS.map(({ tier, title, caption }) => (
          <SettingsToggleRow
            key={tier}
            title={title}
            caption={caption}
            checked={tiers[tier]}
            onCheckedChange={(on) => void act({ kind: "tier", tier, on })}
          />
        ))}
      </SettingsWell>
    </SettingsCard>
  );
};

const lastReportStatus = (view: LastReportView) => {
  switch (view.kind) {
    case "report":
      return view.report.sentAt === null
        ? `Queued on ${view.host.name}, not sent yet`
        : `Exactly what left ${view.host.name}`;
    case "unavailable":
      return `Couldn’t read the last report from ${view.names.join(", ")}`;
    case "checking":
      return "Checking hosts…";
    case "none":
      return "Nothing has left any host yet";
  }
};

const EMPTY: Record<Exclude<LastReportView["kind"], "report">, readonly [string, string]> = {
  unavailable: ["No report to show", "A host that couldn’t be read here may have sent one."],
  checking: ["Checking…", "Each host’s last report shows once it answers."],
  none: ["No report yet", "Each host rolls up its first hour and sends it once the hour ends."],
};

const LastReport = ({ hosts }: { readonly hosts: ReadonlyArray<TelemetryHost> }) => {
  const view = lastReportView(hosts);
  const json = view.kind === "report" ? JSON.stringify(view.report.report, null, 2) : null;
  const [copied, setCopied] = useState(false);

  return (
    <SettingsCard
      id="telemetry-last-report"
      tabIndex={-1}
      title="Last report"
      aside={
        view.kind === "report" ? `${view.host.name} · ${hourRange(view.report.hour)}` : undefined
      }
      status={copied ? "Copied" : lastReportStatus(view)}
      action={
        json === null ? undefined : (
          <SettingsButton onClick={() => void writeClipboard(json).then((ok) => setCopied(ok))}>
            Copy
          </SettingsButton>
        )
      }
      className="outline-none"
    >
      {view.kind === "report" ? (
        <SettingsWell rows={false} className="flex-1">
          <pre
            data-testid="telemetry-report-json"
            className="text-text-subtle px-panel py-panel max-h-[240px] overflow-auto font-mono text-[11px] leading-[18px] select-text"
          >
            {json}
          </pre>
        </SettingsWell>
      ) : (
        <SettingsWell className="px-panel flex-1 justify-center py-6" rows={false}>
          <p className="text-body text-text-default">{EMPTY[view.kind][0]}</p>
          <p className="text-caption text-text-subtle">{EMPTY[view.kind][1]}</p>
        </SettingsWell>
      )}
    </SettingsCard>
  );
};

/** "1 host", "2 hosts and this app", "this app". */
const resetScope = (targets: ReadonlyArray<TelemetryHost>) => {
  const hosts = targets.filter((t) => t.app !== true).length;
  const app = targets.length > hosts;
  const counted = hosts === 1 ? "1 host" : `${hosts} hosts`;

  if (hosts === 0) return "this app";

  return app ? `${counted} and this app` : counted;
};

const InstallationIds = ({ hosts }: { readonly hosts: ReadonlyArray<TelemetryHost> }) => {
  const rows = idRows(hosts);
  const targets = resettable(hosts);
  const [problem, setProblem] = useState<string | null>(null);

  const reset = async () => {
    const failed = await resetInstallationIds(targets);
    setProblem(failed.length === 0 ? null : `Couldn’t reset ${failed.join("; ")}`);
  };

  // No Host left to reset closes an open confirm, as a row's disabled reason does (21-2).
  const { asking, trigger, cancel, ask, stop, confirm } = useSettingsConfirm(
    targets.length === 0,
    () => void reset()
  );

  const local = hasClientCapability("localHostRpcs");

  const status = asking
    ? `New IDs on ${resetScope(targets)}; earlier reports can’t be linked to them.`
    : (problem ??
      (local ? "Linked to no account or to each other" : "Shown and reset in the Desktop App"));

  return (
    <SettingsCard
      title="Installation IDs"
      aside="Random · one per install"
      status={status}
      onKeyDown={(event) => {
        if (asking && event.key === "Escape") {
          event.stopPropagation();
          stop();
        }
      }}
      action={
        // Reading and resetting Installation IDs is Desktop App only (ENG-1705).
        !local ? undefined : asking ? (
          <span className="flex items-center gap-2" data-slot="settings-confirm-row" data-asking="">
            <SettingsButton ref={cancel} variant="ghost" onClick={stop}>
              Cancel
            </SettingsButton>
            <SettingsButton variant="danger" onClick={confirm}>
              Reset IDs
            </SettingsButton>
          </span>
        ) : (
          <SettingsButton ref={trigger} disabled={targets.length === 0} onClick={ask}>
            Reset IDs
          </SettingsButton>
        )
      }
    >
      <SettingsWell className="flex-1">
        {rows.map((row) => (
          <SettingsHostRow
            key={row.key}
            name={row.name}
            colour={row.colour}
            fact={row.fact}
            offline={row.offline}
          />
        ))}
      </SettingsWell>
    </SettingsCard>
  );
};

const NeverSent = () => (
  <SettingsCard title="Never sent" aside="The schema has no field for any of these">
    <SettingsWell rows={false} className="@container">
      <ul className="px-panel grid grid-cols-1 gap-x-6 gap-y-2.5 py-[calc(var(--spacing-panel)+2px)] @[36rem]:grid-cols-2">
        {NEVER_SENT.map((item) => (
          <li key={item} className="text-body text-text-default">
            {item}
          </li>
        ))}
      </ul>
    </SettingsWell>
  </SettingsCard>
);

/** Opening the page counts as having seen what's sent: the hold is released here and on each Host. */
const useReleaseOnOpen = () => {
  const loaded = useSettings((s) => s.version !== "");
  const act = useConsentAction();
  const released = useRef(false);

  useEffect(() => {
    if (!loaded || released.current) return;
    released.current = true;
    void act({ kind: "dismiss", at: new Date().toISOString() });
  }, [loaded, act]);
};

export const TelemetryPage = () => {
  const info = sectionInfo("telemetry");
  const hosts = useTelemetryHosts();
  const withApp = [...hosts, ...useClientTelemetry()];
  const rails = reportedRails(withApp);
  const settings = useSettings((s) => s.productTelemetry);
  const tiers = effectiveTiers(settings, useChannel());

  useReleaseOnOpen();

  return (
    <SettingsPage
      title={info.title}
      blurb={info.blurb}
      scope="All your hosts"
      scopeIcon={<ServerIcon size={12} />}
    >
      <SettingsCard
        title="Where it goes"
        aside={whereAside(withApp, hourLabel)}
        status={whereStatus(withApp, tiers)}
        action={
          <SettingsButton
            onClick={() => {
              const card = document.getElementById("telemetry-last-report");
              card?.scrollIntoView({ block: "center" });
              card?.focus();
            }}
          >
            View last report
          </SettingsButton>
        }
      >
        <WhereItGoes
          hosts={withApp.map((h) => hostNode(h, hourLabel))}
          reports={rails.reports}
          profiles={rails.profiles}
        />
      </SettingsCard>
      <WhatsSent />
      <SettingsGrid>
        <LastReport hosts={withApp} />
        <InstallationIds hosts={withApp} />
      </SettingsGrid>
      <NeverSent />
    </SettingsPage>
  );
};
