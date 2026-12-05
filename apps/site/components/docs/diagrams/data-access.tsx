"use client";

/**
 * What agents may do with a data source (apps/daemon data/approvalStore.ts): reads by locality and
 * approval, writes by the Writes setting, which defaults to Allowed on local sources only.
 */
import { Kicker, SegmentedControl } from "@polaris/ui";
import { type ReactNode, useState } from "react";
import { InstrumentFigure, WellBody } from "./instrument";

type Where = "local" | "remote";

type Approval = "none" | "approved";

type Writes = "ask" | "off";

type Access = { readonly where: Where; readonly approval: Approval; readonly writes: Writes };

/** The connection bar's words for the agents' access (features/data/model/source.ts). */
function barText({ where, approval, writes }: Access) {
  if (where === "remote" && approval === "none")
    return "Agents can't reach it until you approve it";
  const words = writes === "ask" ? "writes ask you" : "writes off";

  if (where === "local") return `Agents read · ${words}`;

  return writes === "off" ? "Approved · agents read only" : `Approved · ${words}`;
}

function readOutcome({ where, approval }: Access) {
  if (where === "local") return "Runs without asking.";

  return approval === "approved"
    ? "Runs without asking: you approved this data source."
    : "Waits: Polaris asks you to approve the data source first. You decide once per host.";
}

function writeOutcome(access: Access) {
  if (access.writes === "off") return "Refused: writes are off for this data source.";

  if (access.where === "remote" && access.approval === "none")
    return "Waits for the data source approval, then asks you like any write.";

  return "Asks you each time. The approval shows the SQL, a dry run that was rolled back, and the rows before and after.";
}

function Choice({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
      <Kicker>{label}</Kicker>
      {children}
    </div>
  );
}

function Outcome({ who, text }: { readonly who: string; readonly text: string }) {
  return (
    <div className="flex flex-col gap-0.5 @[30rem]:flex-row @[30rem]:gap-3">
      <span className="text-label text-text-strong shrink-0 @[30rem]:w-32">{who}</span>
      <span className="text-body text-text-default">{text}</span>
    </div>
  );
}

export function DataAgentAccess() {
  const [where, setWhere] = useState<Where>("local");
  const [approval, setApproval] = useState<Approval>("none");
  const [writes, setWrites] = useState<Writes>("ask");
  const access = { where, approval, writes };

  // A source starts with writes allowed when local and off when remote, as the daemon defaults.
  const pickWhere = (next: Where) => {
    setWhere(next);
    setWrites(next === "local" ? "ask" : "off");
  };

  return (
    <InstrumentFigure
      label="What agents can do with a data source"
      className="@container"
      header={{ title: "Agent access" }}
      wells={[
        <WellBody key="choices" className="gap-3">
          <Choice label="Where the database runs">
            <SegmentedControl
              aria-label="Where the database runs"
              variant="well"
              value={where}
              onValueChange={pickWhere}
              options={[
                { value: "local", label: "On the host" },
                { value: "remote", label: "Anywhere else" },
              ]}
            />
          </Choice>
          {where === "remote" ? (
            <Choice label="Data source approval">
              <SegmentedControl
                aria-label="Data source approval"
                variant="well"
                value={approval}
                onValueChange={setApproval}
                options={[
                  { value: "none", label: "Not yet" },
                  { value: "approved", label: "Approved" },
                ]}
              />
            </Choice>
          ) : null}
          <Choice label="Writes">
            <SegmentedControl
              aria-label="Writes"
              variant="well"
              value={writes}
              onValueChange={setWrites}
              options={[
                { value: "ask", label: "Allowed" },
                { value: "off", label: "Off" },
              ]}
            />
          </Choice>
        </WellBody>,
        <WellBody key="outcome" className="gap-3">
          <div aria-live="polite" className="flex flex-col gap-3">
            <Outcome who="An agent reads" text={readOutcome(access)} />
            <Outcome who="An agent writes" text={writeOutcome(access)} />
          </div>
        </WellBody>,
      ]}
      footer={{ status: barText(access) }}
    />
  );
}
