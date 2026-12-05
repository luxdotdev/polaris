"use client";

/**
 * Requests' sidebar lists and the origin approval (apps/desktop features/requests/ui/sidebar,
 * SendLog.tsx, approval/model.ts), with the copy the app uses.
 */
import { Button, cn, Kicker } from "@polaris/ui";
import { useState } from "react";
import { CHECKOUT } from "./mode-frame";

const REQUESTS = [
  { method: "POST", name: "Recalculate overdue" },
  { method: "GET", name: "List overdue" },
  { method: "GET", name: "Customer" },
] as const;

export function RequestList() {
  return (
    <div className="flex flex-col gap-1">
      <Kicker className="px-2">IN THIS CHECKOUT</Kicker>
      <span className="text-caption text-text-subtle px-2 font-mono">http/invoices.http</span>
      {REQUESTS.map((r, i) => (
        <span
          key={r.name}
          className={cn(
            "text-label flex h-7 items-center gap-2 rounded-[8px] px-2",
            i === 0 ? "bg-fill-selected text-text-strong" : "text-text-default"
          )}
        >
          <span className="text-micro text-text-subtle w-10 shrink-0 font-mono">{r.method}</span>
          {r.name}
        </span>
      ))}
    </div>
  );
}

export type LogSend = {
  readonly status: string;
  readonly method: string;
  readonly path: string;
  readonly duration: string;
  readonly by: string;
  readonly failed?: boolean;
};

const EARLIER: readonly LogSend[] = [
  { status: "201", method: "POST", path: "/invoices", duration: "112 ms", by: "you" },
  {
    status: "500",
    method: "POST",
    path: "/invoices/import",
    duration: "2.1 s",
    by: "Fix overdue totals",
    failed: true,
  },
];

function SendRow({ send }: { readonly send: LogSend }) {
  return (
    <li className="flex flex-col gap-0.5 px-2 py-1.5">
      <span className="flex items-baseline gap-2 font-mono">
        <span
          className={cn(
            "text-micro tabular w-8 shrink-0",
            send.failed ? "text-severity-critical-text" : "text-text-subtle"
          )}
        >
          {send.status}
        </span>
        <span className="text-caption text-text-default min-w-0 flex-1 [overflow-wrap:anywhere]">
          {send.path}
        </span>
        <span className="text-micro text-text-subtle tabular shrink-0">{send.duration}</span>
      </span>
      <span className="text-micro text-text-subtle pl-10">
        <span className="font-mono">{send.method}</span> · {send.by}
      </span>
    </li>
  );
}

/** The checkout's sends, the figure's latest first; refused or denied ones read "—". */
export function SendLog({ latest }: { readonly latest: readonly LogSend[] }) {
  return (
    <div className="flex flex-col gap-1">
      <Kicker className="px-2">LAST HOUR</Kicker>
      <ul className="flex flex-col">
        {latest.map((send, i) => (
          <SendRow key={`${i}-${send.path}`} send={send} />
        ))}
      </ul>
      <Kicker className="px-2 pt-1">EARLIER TODAY</Kicker>
      <ul className="flex flex-col">
        {EARLIER.map((send) => (
          <SendRow key={send.path} send={send} />
        ))}
      </ul>
    </div>
  );
}

const ROWS = [
  ["Origin", "https://staging.ledger.dev"],
  ["From", "{{base}} · env staging"],
  ["Send", "POST /invoices/overdue · a write"],
  ["By", "Fix overdue totals · turn 12"],
] as const;

type Scope = "reads-and-writes" | "reads";

/** The origin approval card in the agent session, pre-selected to what the waiting send needs. */
export function OriginApproval({ onDecide }: { readonly onDecide: (approved: boolean) => void }) {
  const [scope, setScope] = useState<Scope>("reads-and-writes");

  const scopes = [
    { id: "reads-and-writes", label: "Reads and writes", note: "this send is a POST" },
    { id: "reads", label: "Reads only", note: "GET, HEAD, OPTIONS" },
  ] as const;

  return (
    <div className="border-needs-you/40 bg-raised m-3 flex flex-col gap-3 rounded-[12px] border p-4">
      <span className="text-label text-text-strong">Let agents send to staging.ledger.dev?</span>
      <span className="text-body text-text-default">
        Fix overdue totals wants to POST /invoices/overdue there. It isn&apos;t on this host, so no
        agent can send to it until you approve it.
      </span>
      <dl className="bg-well flex flex-col gap-1 rounded-[8px] px-3 py-2">
        {ROWS.map(([label, value]) => (
          <div key={label} className="flex flex-wrap items-baseline gap-x-3">
            <dt className="w-14 shrink-0">
              <Kicker>{label}</Kicker>
            </dt>
            <dd className="text-code-inline text-text-default min-w-0 font-mono [overflow-wrap:anywhere]">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <div role="radiogroup" aria-label="What agents may send" className="flex flex-col gap-1">
        {scopes.map((s) => (
          <button
            key={s.id}
            type="button"
            role="radio"
            aria-checked={scope === s.id}
            onClick={() => setScope(s.id)}
            className="text-body text-text-default flex cursor-default items-center gap-2 text-left"
          >
            <span
              className={cn(
                "size-3 shrink-0 rounded-full border",
                scope === s.id ? "border-text-strong border-[4px]" : "border-text-subtle"
              )}
            />
            {s.label}
            <span className="text-caption text-text-subtle">{s.note}</span>
          </button>
        ))}
      </div>
      <span className="text-caption text-text-subtle">
        For this origin only. Reads only denies this send.
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-caption text-text-subtle flex-1">Remembered on {CHECKOUT.host}</span>
        <Button size="sm" variant="ghost" onClick={() => onDecide(false)}>
          Deny
        </Button>
        <Button size="sm" onClick={() => onDecide(scope === "reads-and-writes")}>
          Approve
        </Button>
      </div>
    </div>
  );
}
