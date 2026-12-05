"use client";

/**
 * Review and constellations on the phone: a turn's Review (MX-N) with its Risk Summary and a
 * finding, and a claim the lead handed you (MX-AA), answered with Accept or Send back.
 */
import { Button, cn, SegmentedControl } from "@polaris/ui";
import { useState } from "react";
import { PhoneBeside, PhoneFrame } from "./phone-frame";
import { MButton, MKicker, StarMark } from "./phone-kit";

type View = "review" | "claim";

type Verdict = "accept" | "send-back";

function Back({ label }: { readonly label: string }) {
  return (
    <span className="text-text-default flex items-center gap-1 px-3 text-[13px]">
      <svg width="8" height="13" viewBox="0 0 10 16" aria-hidden="true">
        <path
          d="M8 2L2 8l6 6"
          className="fill-none stroke-current"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </svg>
      {label}
    </span>
  );
}

const READOUT: ReadonlyArray<readonly [string, number]> = [
  ["Critical", 0],
  ["High", 1],
  ["Medium", 1],
  ["Low", 0],
];

function Readout() {
  return (
    <div className="grid grid-cols-4 gap-1">
      {READOUT.map(([label, n]) => (
        <span key={label} className="bg-well flex flex-col items-center rounded-[8px] py-1.5">
          <span className="text-text-strong font-mono text-[14px] tabular-nums">{n}</span>
          <span className="text-text-subtle text-[9.5px]">{label}</span>
        </span>
      ))}
    </div>
  );
}

function Hunk() {
  return (
    <div className="bg-ground overflow-hidden rounded-[8px] font-mono text-[10px] leading-[15px]">
      <p className="bg-diff-removed-bg text-diff-removed-text px-2">
        - DROP INDEX invoices_by_customer;
      </p>
      <p className="bg-diff-added-bg text-diff-added-text px-2">+ ALTER TABLE invoices RENAME …</p>
      <p className="text-text-subtle px-2"> CREATE INDEX invoices_by_account</p>
    </div>
  );
}

function ReviewScreen() {
  return (
    <div className="flex flex-col gap-2.5 pt-1">
      <Back label="Review" />
      <div className="px-4">
        <p className="text-text-strong text-[17px] font-semibold">Migrate billing schema</p>
        <p className="text-text-subtle text-[11.5px]">Turn 7 · read 3 files at 9be04d</p>
      </div>
      <div className="bg-panel border-hairline mx-3 flex flex-col gap-2 rounded-[16px] border p-3">
        <div className="flex items-center gap-1.5">
          <StarMark size={11} className="text-starlight" />
          <span className="text-text-strong text-[12.5px] font-medium">Polaris summary</span>
          <span className="text-text-subtle ml-auto font-mono text-[10px]">1m ago</span>
        </div>
        <Readout />
      </div>
      <MKicker className="px-4">Findings · 2</MKicker>
      <div className="bg-panel border-hairline mx-3 flex flex-col gap-2 rounded-[16px] border p-3">
        <span className="bg-severity-high-fill text-severity-high-text w-fit rounded-full px-2 py-px text-[10.5px] font-medium">
          High
        </span>
        <p className="text-text-strong text-[13px] leading-[17px] font-medium">
          The old index goes before the new one exists
        </p>
        <p className="text-text-subtle font-mono text-[10px]">migrations/0042_billing.sql:14</p>
        <Hunk />
        <MButton>Ask Claude Code to fix</MButton>
      </div>
      <div className="bg-panel mx-3 flex items-center gap-2 rounded-[12px] px-3 py-2">
        <span className="bg-severity-medium-fill text-severity-medium-text rounded-full px-2 py-px text-[10.5px] font-medium">
          Medium
        </span>
        <span className="text-text-default truncate text-[12px]">No down migration</span>
      </div>
      <div className="absolute inset-x-0 bottom-[18px] flex justify-center">
        <div className="bg-raised border-hairline flex gap-1.5 rounded-full border p-1.5">
          <MButton kind="quiet">Send back</MButton>
          <MButton kind="filled">Accept turn 7</MButton>
        </div>
      </div>
    </div>
  );
}

type TaskStar = "done" | "review" | "working" | "waiting";

const BANDS: ReadonlyArray<readonly [string, ReadonlyArray<TaskStar>]> = [
  ["A", ["done", "done", "done"]],
  ["B", ["done", "review", "working"]],
  ["C", ["waiting", "waiting"]],
];

const STAR: Record<TaskStar, string> = {
  done: "bg-text-strong",
  review: "bg-needs-you",
  working: "bg-text-strong animate-pulse",
  waiting: "border border-text-faint",
};

function Chart() {
  return (
    <div className="bg-panel border-hairline mx-3 flex flex-col gap-2 rounded-[16px] border p-3">
      <div className="flex items-center justify-between">
        <MKicker>Billing schema · lead</MKicker>
        <span className="text-text-subtle font-mono text-[10px]">4 of 8 done</span>
      </div>
      {BANDS.map(([band, stars]) => (
        <div key={band} className="flex items-center gap-3">
          <span className="text-text-subtle w-3 font-mono text-[10px]">{band}</span>
          {stars.map((s, i) => (
            <span key={`${band}${i}`} className={cn("size-[9px] rounded-full", STAR[s])} />
          ))}
        </div>
      ))}
    </div>
  );
}

function ClaimSheet({
  verdict,
  sent,
  onChoose,
  onSend,
}: {
  readonly verdict: Verdict | null;
  readonly sent: boolean;
  readonly onChoose: (v: Verdict) => void;
  readonly onSend: () => void;
}) {
  return (
    <div className="bg-panel border-hairline absolute inset-x-0 bottom-0 flex flex-col gap-2 rounded-t-[24px] border-t px-4 pt-2 pb-8">
      <span className="bg-text-faint mx-auto h-[4px] w-9 rounded-full" />
      <MKicker>B2 · claim</MKicker>
      <p className="text-text-strong text-[14px] font-semibold">Move invoices to the new schema</p>
      <div className="font-mono text-[10.5px] leading-4">
        <p className="text-text-subtle">a41c9e2</p>
        <p className="text-accepted-text">✓ bun test billing</p>
        <p className="text-accepted-text">✓ typecheck</p>
        <p className="text-text-subtle">· ran the migration on staging</p>
      </div>
      <p className="text-text-default text-[12.5px] leading-[17px]">
        Should the old table stay for one release?
      </p>
      {sent ? (
        <p aria-live="polite" className="text-text-strong text-[12.5px] font-medium">
          Sent to the lead
        </p>
      ) : verdict === null ? (
        <>
          <div className="flex gap-1.5">
            <MButton kind="filled" className="flex-1" onClick={() => onChoose("accept")}>
              Accept
            </MButton>
            <MButton className="flex-1" onClick={() => onChoose("send-back")}>
              Send back
            </MButton>
          </div>
          <p className="text-text-subtle text-[11px]">
            Either one asks for your answer, then tells the lead.
          </p>
        </>
      ) : (
        <>
          <div className="border-hairline flex items-center gap-2 rounded-full border py-1 pr-1 pl-3">
            <span className="text-text-strong flex-1 truncate text-[12.5px]">
              {verdict === "accept" ? "Yes, keep it for one release" : "Keep the old table for now"}
            </span>
            <MButton kind="filled" onClick={onSend}>
              {verdict === "accept" ? "Accept" : "Send back"}
            </MButton>
          </div>
          <p className="text-text-subtle text-[11px]">
            {verdict === "accept"
              ? "Approves the claim and tells the lead to merge it."
              : "Tells the lead to send it back with your answer."}
          </p>
        </>
      )}
    </div>
  );
}

function ClaimScreen(props: Parameters<typeof ClaimSheet>[0]) {
  return (
    <div className="flex h-full flex-col gap-2.5 pt-1">
      <Back label="Sessions" />
      <Chart />
      <p className="text-text-default px-4 text-[12.5px] leading-[17px]">
        B2 is ready. Its checks pass. The worker asks one question before I merge it.
      </p>
      <ClaimSheet {...props} />
    </div>
  );
}

const TEXT: Record<View, string> = {
  review:
    "A turn's Review opens with the Polaris summary and its count of findings by severity. Each finding shows the lines it flags. Accept and Send back sit at the foot.",
  claim:
    "When the lead hands you a claim, its sheet shows the worker's checks and question. Choose Accept or Send back, type your answer, and the lead gets both.",
};

/** Review and a constellation claim on the phone, one at a time. */
export function PhoneReview() {
  const [view, setView] = useState<View>("review");
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [sent, setSent] = useState(false);

  const reset = () => {
    setVerdict(null);
    setSent(false);
  };

  return (
    <PhoneBeside
      label="A turn's Review and a constellation claim on the phone"
      phone={
        <PhoneFrame
          label={view === "review" ? "A turn's Review on the phone" : "A claim sheet on the phone"}
        >
          {view === "review" ? (
            <ReviewScreen />
          ) : (
            <ClaimScreen
              verdict={verdict}
              sent={sent}
              onChoose={setVerdict}
              onSend={() => setSent(true)}
            />
          )}
        </PhoneFrame>
      }
      aside={
        <>
          <SegmentedControl
            aria-label="Screen"
            variant="well"
            value={view}
            onValueChange={(next) => {
              setView(next);
              reset();
            }}
            options={[
              { value: "review", label: "Turn review" },
              { value: "claim", label: "Constellation claim" },
            ]}
          />
          <p aria-live="polite" className="text-site-copy text-[15px] leading-6">
            {TEXT[view]}
          </p>
          {view === "claim" && verdict !== null ? (
            <span>
              <Button size="sm" variant="ghost" onClick={reset}>
                Start again
              </Button>
            </span>
          ) : null}
        </>
      }
    />
  );
}
