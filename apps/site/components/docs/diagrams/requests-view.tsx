"use client";

/**
 * The Requests view (⌘6; apps/desktop features/requests): a `.http` request, its send with the
 * trace it started, and the send log. The reader picks the environment and who sends.
 */
import { Button, cn, Kbd, Kicker, SegmentedControl } from "@polaris/ui";
import { type ReactNode, useState } from "react";
import { ModeFrame, SidebarHeader, StatusBar } from "./mode-frame";
import { type LogSend, OriginApproval, RequestList, SendLog } from "./requests-parts";

type Env = "dev" | "staging";

type Who = "you" | "agent";

type Decision = "approved" | "denied" | null;

const BASE: Readonly<
  Record<Env, { readonly url: string; readonly origin: string; readonly ms: number }>
> = {
  dev: { url: "http://localhost:4000", origin: "local origin", ms: 840 },
  staging: { url: "https://staging.ledger.dev", origin: "remote origin", ms: 1240 },
};

const AUTHOR: Readonly<Record<Who, string>> = { you: "you", agent: "Fix overdue totals" };

const BODY = '{\n  "customerId": "cus_8f2a"\n}';

const TRACE = [
  { name: "send", service: "polaris", depth: 0, at: 0, part: 1 },
  { name: "POST /invoices/overdue", service: "ledger-api", depth: 1, at: 0.01, part: 0.98 },
  { name: "invoices.recalculateOverdue", service: "ledger-api", depth: 2, at: 0.02, part: 0.95 },
  { name: "UPDATE invoices", service: "ledger-api", depth: 3, at: 0.83, part: 0.13 },
] as const;

const HUE = {
  polaris: "var(--color-context-tools)",
  "ledger-api": "var(--color-context-system)",
} as const;

const duration = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

function Section({
  title,
  action,
  children,
}: {
  readonly title: string;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="border-hairline flex flex-col gap-1.5 border-t px-4 py-3">
      <span className="flex items-center gap-2">
        <Kicker className="flex-1">{title}</Kicker>
        {action === undefined ? null : (
          <span className="text-caption text-text-default flex items-center gap-1.5">{action}</span>
        )}
      </span>
      {children}
    </div>
  );
}

function Sent({ env, who }: { readonly env: Env; readonly who: Who }) {
  const { ms } = BASE[env];

  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-2 px-4 py-3">
        <span className="text-heading-sm text-text-strong font-mono font-semibold">200 OK</span>
        <span className="text-caption text-text-subtle font-mono">· {duration(ms)}</span>
        <span className="text-caption text-text-subtle ml-auto font-mono">
          {AUTHOR[who]} · 14:02:11
        </span>
      </div>
      <pre className="text-code-inline text-text-default px-4 pb-3 font-mono">
        {'{ "recalculated": 214 }'}
      </pre>
      <Section
        title="TRACE"
        action={
          <>
            Open in Traces <Kbd variant="plain">⌘5</Kbd>
          </>
        }
      >
        {TRACE.map((span) => (
          <div key={span.name} className="flex items-center gap-2">
            <span
              className="text-code-inline text-text-default w-[55%] min-w-0 font-mono [overflow-wrap:anywhere]"
              style={{ paddingLeft: span.depth * 10 }}
            >
              {span.name} <span className="text-text-subtle">· {span.service}</span>
            </span>
            <span className="relative h-2 flex-1">
              <span
                className="absolute h-2 rounded-[2px] opacity-65"
                style={{
                  left: `${span.at * 100}%`,
                  width: `${span.part * 100}%`,
                  background: HUE[span.service],
                }}
              />
            </span>
          </div>
        ))}
      </Section>
      <Section
        title="DATA"
        action={
          <>
            Open in Data <Kbd variant="plain">⌘4</Kbd>
          </>
        }
      >
        <span className="text-code-inline font-mono">
          <span className="text-text-default">invoices</span>{" "}
          <span className="text-git-modified-text">wrote</span>
        </span>
      </Section>
    </>
  );
}

function Outcome({
  env,
  who,
  decision,
  onDecide,
}: {
  readonly env: Env;
  readonly who: Who;
  readonly decision: Decision;
  readonly onDecide: (approved: boolean) => void;
}) {
  const gated = who === "agent" && env === "staging";

  if (!gated || decision === "approved") return <Sent env={env} who={who} />;

  if (decision === "denied")
    return (
      <p className="text-body text-text-default px-4 py-3">
        Denied. The agent&apos;s send didn&apos;t go.
      </p>
    );

  return <OriginApproval onDecide={onDecide} />;
}

/** What the send log shows first: the figure's send, or "—" when it didn't go. */
function latestSend(env: Env, who: Who, decision: Decision): LogSend {
  const gated = who === "agent" && env === "staging";
  const went = !gated || decision === "approved";

  return {
    status: went ? "200" : "—",
    method: "POST",
    path: "/invoices/overdue?recalculate=true",
    duration: went ? duration(BASE[env].ms) : "0 ms",
    by: AUTHOR[who],
  };
}

const OLDER: LogSend = {
  status: "200",
  method: "GET",
  path: "/invoices/overdue?limit=50",
  duration: "96 ms",
  by: "Fix overdue totals",
};

export function RequestsView() {
  const [view, setView] = useState<"requests" | "log">("requests");
  const [env, setEnv] = useState<Env>("dev");
  const [who, setWho] = useState<Who>("you");
  const [decision, setDecision] = useState<Decision>(null);
  const base = BASE[env];

  return (
    <ModeFrame
      label="The Requests view: a request, its send and the send log"
      mode="Requests"
      sidebar={
        <>
          <SidebarHeader />
          <SegmentedControl
            aria-label="Requests or send log"
            variant="fill"
            value={view}
            onValueChange={setView}
            options={[
              { value: "requests", label: "Requests" },
              { value: "log", label: "Send log" },
            ]}
          />
          {view === "requests" ? (
            <RequestList />
          ) : (
            <SendLog latest={[latestSend(env, who, decision), OLDER]} />
          )}
        </>
      }
    >
      <div className="bg-well ring-hairline mx-2 mt-2 flex min-h-10 flex-wrap items-center gap-2 rounded-[8px] px-1.5 py-1 ring-1 ring-inset">
        <span className="bg-raised text-caption text-text-strong rounded-[6px] px-2 py-1 font-mono font-semibold">
          POST
        </span>
        <span className="text-code-inline text-text-default min-w-[11rem] flex-1 font-mono [overflow-wrap:anywhere]">
          <span className="text-starlight">{"{{base}}"}</span>/invoices/overdue?recalculate=true
        </span>
        <SegmentedControl
          aria-label="Environment"
          variant="well"
          value={env}
          onValueChange={(next) => {
            setEnv(next);
            setDecision(null);
          }}
          options={[
            { value: "dev", label: "env dev" },
            { value: "staging", label: "env staging" },
          ]}
        />
        <Button size="sm">
          Send <Kbd variant="plain">⌘↵</Kbd>
        </Button>
      </div>
      <div className="flex min-w-0 flex-col @[900px]:flex-row">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-baseline gap-x-2 px-4 pt-3">
            <span className="text-label text-text-strong">Recalculate overdue</span>
            <span className="text-caption text-text-subtle font-mono">http/invoices.http</span>
          </div>
          <div className="text-caption flex gap-4 px-4 pt-2">
            {["Params", "Headers", "Body", "Auth"].map((tab) => (
              <span
                key={tab}
                className={cn(tab === "Headers" ? "text-text-strong" : "text-text-subtle")}
              >
                {tab}
              </span>
            ))}
          </div>
          <div className="text-code-inline flex flex-col gap-0.5 px-4 pt-2 font-mono">
            <span>
              <span className="text-text-subtle">Content-Type:</span>{" "}
              <span className="text-text-default">application/json</span>
            </span>
            <span className="text-caption text-text-subtle font-sans">
              traceparent added on send
            </span>
          </div>
          <pre className="text-code-inline text-text-default px-4 py-3 font-mono">{BODY}</pre>
          <div className="border-hairline mt-auto flex flex-wrap items-baseline gap-x-3 border-t px-4 py-2.5">
            <Kicker>VARIABLES</Kicker>
            <span className="text-caption text-starlight font-mono">base</span>
            <span className="text-caption text-text-default font-mono">{base.url}</span>
            <span className="text-caption text-text-subtle">{base.origin}</span>
          </div>
        </div>
        <div className="border-hairline flex min-w-0 flex-1 flex-col border-t @[900px]:border-t-0 @[900px]:border-l">
          <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
            <Kicker className="flex-1">SENT BY</Kicker>
            <SegmentedControl
              aria-label="Who sends"
              variant="well"
              value={who}
              onValueChange={(next) => {
                setWho(next);
                setDecision(null);
              }}
              options={[
                { value: "you", label: "You" },
                { value: "agent", label: "An agent" },
              ]}
            />
          </div>
          <div aria-live="polite">
            <Outcome
              env={env}
              who={who}
              decision={decision}
              onDecide={(ok) => setDecision(ok ? "approved" : "denied")}
            />
          </div>
        </div>
      </div>
      <StatusBar>Sends from devbox · traces to 127.0.0.1:4319</StatusBar>
    </ModeFrame>
  );
}
