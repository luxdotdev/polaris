"use client";

import { ApprovalCard, Button, cn, Kicker, type SessionState, StateIcon } from "@polaris/ui";
import { type ReactNode, useState } from "react";
import { CLAUDE_TILE_WASH, InstrumentFigure, WellBody } from "./instrument";

type Choice = "approve" | "always" | "deny";

const COMMAND = "bun test test/login.test.ts";

function Step({
  children,
  current = false,
}: {
  readonly children: ReactNode;
  readonly current?: boolean;
}) {
  return (
    <li className="flex min-h-6 items-center gap-2">
      <span
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          current ? "bg-text-default" : "bg-text-faint"
        )}
      />
      <span
        className={cn(
          "text-body min-w-0 break-words",
          current ? "text-text-strong" : "text-text-subtle"
        )}
      >
        {children}
      </span>
    </li>
  );
}

const OUTCOME: Record<
  Choice,
  { readonly steps: readonly string[]; readonly text: string; readonly kicker: string }
> = {
  approve: {
    steps: [`Ran ${COMMAND} · 12 passed`, "Removing the sleep it no longer needs"],
    kicker: "approved once",
    text: "The command runs, and the turn goes on. The next command like it asks again.",
  },
  always: {
    steps: [`Ran ${COMMAND} · 12 passed`, "Removing the sleep it no longer needs"],
    kicker: "approved · remembered",
    text: "The command runs, and the harness stops asking for commands like it. Claude Code saves the rule it suggested with the request, for example one that allows bun test commands. Codex remembers for the rest of this agent session.",
  },
  deny: {
    steps: [
      "Read the refusal: The user declined this action.",
      "Reading the test instead of running it",
    ],
    kicker: "denied",
    text: "The command does not run. The agent reads the refusal and continues the turn another way.",
  },
};

/** The conversation before the request, then what the choice leads to. */
function Turn({ choice }: { readonly choice: Choice | null }) {
  return (
    <WellBody>
      <Kicker parts={["turn 4", choice === null ? "waiting for you" : OUTCOME[choice].kicker]} />
      <ul className="flex flex-col">
        <Step>Read test/login.test.ts</Step>
        <Step current={choice === null}>
          {choice === null ? "Wants to run the login tests" : "Asked to run the login tests"}
        </Step>
        {choice === null
          ? null
          : OUTCOME[choice].steps.map((s, i) => (
              <Step key={s} current={i === 1}>
                {s}
              </Step>
            ))}
      </ul>
    </WellBody>
  );
}

/** An approval card for a command: Approve, Always here or Deny, and what each one does. */
export function ApprovalFlow() {
  const [choice, setChoice] = useState<Choice | null>(null);
  const state: SessionState = choice === null ? "needs-you" : "working";

  return (
    <InstrumentFigure
      label="Answer an approval: Approve, Always here or Deny"
      className={CLAUDE_TILE_WASH}
      header={{
        mark: <StateIcon state={state} harness="claude" size={14} />,
        title: "Fix the flaky login test",
        state: choice === null ? <span className="text-needs-you-text">needs you</span> : "working",
      }}
      wells={[
        <Turn key="turn" choice={choice} />,
        choice === null ? (
          <ApprovalCard
            key="card"
            harness="claude"
            title="Run the login tests"
            summary="Claude Code wants to run a command"
            command={COMMAND}
            where="Mac Studio · polaris · ⎇ fix/login-flake"
            onApprove={() => setChoice("approve")}
            onAlwaysAllow={() => setChoice("always")}
            onDeny={() => setChoice("deny")}
          />
        ) : (
          <p key="outcome" aria-live="polite" className="text-body text-text-default px-4 py-3.5">
            {OUTCOME[choice].text}
          </p>
        ),
      ]}
      footer={{
        status: choice === null ? "1 request waiting" : "back to working",
        action:
          choice === null ? undefined : (
            <Button size="sm" variant="ghost" onClick={() => setChoice(null)}>
              Start again
            </Button>
          ),
      }}
    />
  );
}
