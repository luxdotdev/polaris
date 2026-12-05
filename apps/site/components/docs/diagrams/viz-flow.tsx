"use client";

import { cn } from "@polaris/ui";
import { Fragment } from "react";
import {
  PV_BORDER_STRONG,
  PvBody,
  PvCard,
  type PvMode,
  PvStat,
  PvStats,
  PvTabs,
  useShared,
} from "./viz-kit";

type Tone = "default" | "accent" | "muted";

type FlowNode = {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly about: string;
  readonly tone?: Tone;
  /** The label on the edge that leaves this node. */
  readonly edge?: string;
};

type Version = {
  readonly nodes: readonly FlowNode[];
  readonly p95: string;
  readonly p95Sub: string;
  readonly hops: string;
};

const WEB: FlowNode = {
  id: "web",
  label: "Web app",
  detail: "checkout page",
  about: "Sends the cart and the card token when you press Pay.",
  edge: "POST /checkout",
};

const GATEWAY: FlowNode = {
  id: "gateway",
  label: "API gateway",
  detail: "auth, rate limit",
  about: "Checks the session and the rate limit, then passes the request on.",
};

const VERSIONS: readonly Version[] = [
  {
    nodes: [
      WEB,
      GATEWAY,
      {
        id: "orders",
        label: "Orders service",
        detail: "waits for the charge",
        about: "Saves the order, then calls the payments API and waits for its answer.",
        edge: "charge (1.8 s)",
      },
      {
        id: "payments",
        label: "Payments API",
        detail: "card network",
        about: "Charges the card. The request is open for the whole charge.",
      },
      {
        id: "db",
        label: "Postgres",
        detail: "orders table",
        about: "Stores the order and its payment status.",
      },
    ],
    p95: "1.9 s",
    p95Sub: "the charge is on the request",
    hops: "4",
  },
  {
    nodes: [
      WEB,
      GATEWAY,
      {
        id: "orders",
        label: "Orders service",
        detail: "changed: answers 202",
        about: "Saves the order, puts a payment job on the queue and answers 202 Accepted at once.",
        tone: "accent",
        edge: "enqueue",
      },
      {
        id: "queue",
        label: "Payment jobs",
        detail: "new queue",
        about: "Holds each payment job until a worker takes it. A failed job retries 3 times.",
        edge: "take job",
      },
      {
        id: "worker",
        label: "Payments worker",
        detail: "charges the card",
        about: "Charges the card, then writes the result. The web app polls for the status.",
        edge: "write result",
      },
      {
        id: "db",
        label: "Postgres",
        detail: "orders table",
        about: "Stores the order and its payment status.",
      },
    ],
    p95: "120 ms",
    p95Sub: "was 1.9 s",
    hops: "2",
  },
];

const TABS = [
  { value: "before", label: "Before" },
  { value: "after", label: "After" },
] as const;

type Tab = (typeof TABS)[number]["value"];

function Node({
  node,
  selected,
  onSelect,
}: {
  readonly node: FlowNode;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const accent = node.tone === "accent";

  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      style={{
        boxShadow: accent ? undefined : `inset 0 0 0 1px ${PV_BORDER_STRONG}`,
        outlineColor: "var(--color-text-strong)",
      }}
      className={cn(
        "flex min-w-0 cursor-pointer flex-col items-start gap-0.5 rounded-[8px] px-3 py-2 text-left @[640px]/pv:flex-1",
        accent ? "bg-context-tools" : "bg-well",
        selected && "outline-2 outline-offset-2"
      )}
    >
      <span
        className={cn(
          "w-full truncate text-[13px] leading-[18px] font-medium",
          accent ? "text-panel" : "text-text-strong"
        )}
      >
        {node.label}
      </span>
      <span
        className={cn(
          "w-full truncate text-[12px] leading-4",
          accent ? "text-panel/80" : "text-text-subtle"
        )}
      >
        {node.detail}
      </span>
    </button>
  );
}

/** An edge: down with its label beside it in a narrow frame, across with the label above when wide. */
function Edge({ label }: { readonly label: string | undefined }) {
  return (
    <div
      aria-hidden="true"
      className="flex h-7 items-center gap-2 pl-5 @[640px]/pv:h-auto @[640px]/pv:w-16 @[640px]/pv:shrink-0 @[640px]/pv:flex-col-reverse @[640px]/pv:gap-1 @[640px]/pv:pl-0"
    >
      <svg viewBox="0 0 10 28" className="h-7 w-2.5 shrink-0 @[640px]/pv:hidden">
        <path d="M5 0V22" style={{ stroke: PV_BORDER_STRONG }} strokeWidth={1.5} />
        <path d="M1 21l4 6 4-6z" className="fill-text-subtle" />
      </svg>
      <svg viewBox="0 0 64 10" className="hidden h-2.5 w-16 @[640px]/pv:block">
        <path d="M0 5H57" style={{ stroke: PV_BORDER_STRONG }} strokeWidth={1.5} />
        <path d="M56 1l7 4-7 4z" className="fill-text-subtle" />
      </svg>
      {label === undefined ? null : (
        <span className="text-text-subtle truncate font-mono text-[11px] leading-[14px]">
          {label}
        </span>
      )}
    </div>
  );
}

/** "How does a checkout request move now?": a flow with Before and After tabs; a node explains itself. */
export function CheckoutFlow({ mode }: { readonly mode: PvMode }) {
  const [tab, setTab] = useShared("flow.tab", 1);
  const [picked, setPicked] = useShared("flow.node", 2);
  const version = VERSIONS[tab] ?? VERSIONS[1];

  if (version === undefined) return null;
  const node = version.nodes[picked] ?? version.nodes[0];

  return (
    <PvBody mode={mode}>
      <PvStats>
        <PvStat label="p95 checkout" value={version.p95} sub={version.p95Sub} />
        <PvStat label="Hops on the request" value={version.hops} sub="web app to response" />
      </PvStats>
      <PvTabs<Tab>
        label="Version"
        tabs={TABS}
        value={tab === 0 ? "before" : "after"}
        onChange={(value) => setTab(value === "before" ? 0 : 1)}
      />
      <div className="flex flex-col @[640px]/pv:flex-row @[640px]/pv:items-center">
        {version.nodes.map((item, index) => (
          <Fragment key={item.id}>
            {index === 0 ? null : <Edge label={version.nodes[index - 1]?.edge} />}
            <Node node={item} selected={item === node} onSelect={() => setPicked(index)} />
          </Fragment>
        ))}
      </div>
      {node === undefined ? null : (
        <PvCard>
          <p aria-live="polite">
            <span className="text-text-strong font-medium">{node.label}.</span> {node.about}
          </p>
        </PvCard>
      )}
    </PvBody>
  );
}
