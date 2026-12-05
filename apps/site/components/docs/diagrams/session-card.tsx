"use client";

/** The agent session on its host, beside a phone figure: what your answer does over there. */
import { cn, InstrumentCard, Kicker, type SessionState, StateIcon } from "@polaris/ui";
import type { ReactNode } from "react";
import { CLAUDE_TILE_WASH, WellBody } from "./instrument";

export interface CardStep {
  readonly text: string;
  readonly current?: boolean;
  /** A message you sent, drawn as your bubble. */
  readonly mine?: boolean;
}

function Line({ step }: { readonly step: CardStep }) {
  if (step.mine === true)
    return (
      <li className="flex justify-end py-1">
        <p className="rounded-card bg-fill-selected text-body text-text-strong max-w-[260px] px-3 py-1.5 break-words">
          {step.text}
        </p>
      </li>
    );

  return (
    <li className="flex min-h-6 items-center gap-2">
      <span
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          step.current === true ? "bg-text-default" : "bg-text-faint"
        )}
      />
      <span
        className={cn(
          "text-body min-w-0 break-words",
          step.current === true ? "text-text-strong" : "text-text-subtle"
        )}
      >
        {step.text}
      </span>
    </li>
  );
}

/** An instrument card for one agent session: its state, its turn so far, and a footer. */
export function SessionCard({
  state,
  title,
  kicker,
  steps,
  status,
  action,
  harness = "claude",
}: {
  readonly state: SessionState;
  readonly title: string;
  readonly kicker: readonly string[];
  readonly steps: readonly CardStep[];
  readonly status: ReactNode;
  readonly action?: ReactNode;
  readonly harness?: string;
}) {
  return (
    <InstrumentCard
      className={cn("w-full max-w-full", harness === "claude" && CLAUDE_TILE_WASH)}
      header={{
        mark: <StateIcon state={state} harness={harness} size={14} />,
        title,
        state:
          state === "needs-you" ? <span className="text-needs-you-text">needs you</span> : state,
      }}
      wells={[
        <WellBody key="turn">
          <Kicker parts={kicker} />
          <ul aria-live="polite" className="flex flex-col">
            {steps.map((step) => (
              <Line key={step.text} step={step} />
            ))}
          </ul>
        </WellBody>,
      ]}
      footer={{ status, action }}
    />
  );
}
