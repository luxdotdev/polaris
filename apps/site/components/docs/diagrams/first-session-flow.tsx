"use client";

/**
 * A first agent session, stepped as the Desktop App shows it: the new-session page
 * (features/session/ui/NewSessionPage.tsx), the running turn, the approval, the changes.
 */
import {
  ApprovalCard,
  ChevronDownIcon,
  Composer,
  GitStatusLetter,
  HarnessChoice,
  HarnessPicker,
  Kbd,
  type SessionState,
  STATE_LABELS,
  StateIcon,
} from "@polaris/ui";
import { type ReactNode, useState } from "react";
import { AgentRow, Prompt, ReplyText, ToolRun } from "./app-transcript";
import { CLAUDE_TILE_WASH } from "./instrument";
import { StageTitle, StepTour, type TourStep } from "./step-tour";

const PROMPT = "The login test fails about one run in five. Find out why and fix it.";

const COMMAND = "bun test test/login.test.ts";

const Screen = ({ children }: { readonly children: ReactNode }) => (
  <div className={`flex flex-col gap-4 px-3 py-4 @[520px]:px-5 ${CLAUDE_TILE_WASH}`}>
    {children}
  </div>
);

const MODEL: Record<"claude" | "codex", string> = { claude: "Opus 5.5", codex: "GPT-5.5" };

function NewSession() {
  const [harness, setHarness] = useState<"claude" | "codex">("claude");

  return (
    <Screen>
      <StageTitle
        kicker="New session · web"
        title="What should happen next?"
        line="Runs on This Mac in ~/code/web, in place."
      />
      <Composer
        harness={harness}
        model={MODEL[harness]}
        picker={<HarnessPicker harness={harness} model={MODEL[harness]} celestial="ringed" />}
        tools={
          <span className="rounded-control border-text-strong/8 text-caption text-text-subtle inline-flex h-6 items-center gap-1.5 border px-2.5 font-medium">
            Auto
            <ChevronDownIcon size={10} />
          </span>
        }
        prominentSend
        input={<span className="text-body text-text-strong py-px">{PROMPT}</span>}
      />
      <HarnessChoice
        aria-label="Harness"
        className="flex-col @[440px]:flex-row"
        value={harness}
        onValueChange={(next) => setHarness(next === "codex" ? "codex" : "claude")}
        harnesses={[
          { kind: "claude", caption: MODEL.claude },
          { kind: "codex", caption: MODEL.codex },
        ]}
      />
    </Screen>
  );
}

function Heading({ state }: { readonly state: SessionState }) {
  return (
    <div className="flex items-center gap-2.5">
      <StateIcon state={state} harness="claude" size={16} />
      <div className="flex min-w-0 flex-col">
        <span className="text-heading-sm text-text-strong">Fix the flaky login test</span>
        <span className="text-caption text-text-subtle">
          Claude Code ·{" "}
          <span className={state === "needs-you" ? "text-needs-you-text" : undefined}>
            {STATE_LABELS[state]}
          </span>
        </span>
      </div>
    </div>
  );
}

const READ = [
  ["Read", "test/login.test.ts"],
  ["Read", "src/auth/session.ts"],
  ["Search", "setTimeout"],
] as const;

function Turn({
  state,
  children,
}: {
  readonly state: SessionState;
  readonly children?: ReactNode;
}) {
  return (
    <Screen>
      <Heading state={state} />
      <Prompt text={PROMPT} meta="Opus 5.5 · just now" />
      <AgentRow harness="claude" lead>
        <ToolRun summary="Read 2 files, searched once" calls={READ} />
      </AgentRow>
      {children}
    </Screen>
  );
}

function Working() {
  return (
    <Turn state="working">
      <AgentRow harness="claude">
        <ReplyText>
          <p>
            The test waits a fixed 50 ms for the session cookie, and the write sometimes takes
            longer.
          </p>
        </ReplyText>
      </AgentRow>
      <Composer
        harness="claude"
        model="Opus 5.5"
        working={{ elapsed: "0:42" }}
        input={
          <span className="text-body text-text-subtle py-px">
            Steer this turn · ⌘↵ to queue a follow-up
          </span>
        }
      />
    </Turn>
  );
}

function NeedsYou({ onAnswer }: { readonly onAnswer: () => void }) {
  return (
    <Turn state="needs-you">
      <ApprovalCard
        harness="claude"
        title="Run the login tests"
        summary="Claude Code wants to run a command"
        command={COMMAND}
        where="This Mac · web"
        onApprove={onAnswer}
        onAlwaysAllow={onAnswer}
        onDeny={onAnswer}
      />
    </Turn>
  );
}

const FILES = [
  { path: "test/login.test.ts", added: 6, removed: 4 },
  { path: "src/auth/session.ts", added: 8, removed: 2 },
] as const;

function Changes() {
  return (
    <Turn state="idle">
      <AgentRow harness="claude">
        <ReplyText>
          <p>The test now waits for the cookie instead of sleeping. It passed 12 runs in a row.</p>
        </ReplyText>
      </AgentRow>
      <div className="border-hairline bg-raised flex flex-col rounded-[12px] border py-2">
        <div className="flex items-center gap-2 px-3 pb-1">
          <span className="text-label text-text-strong flex-1">Changes · 2 files</span>
          <span className="text-code-inline font-mono">
            <span className="text-diff-added-text">+14</span>{" "}
            <span className="text-diff-removed-text">−6</span>
          </span>
        </div>
        {FILES.map((file) => (
          <div key={file.path} className="flex h-7 items-center gap-2 px-3">
            <GitStatusLetter status="modified" />
            <span className="text-code-inline text-text-default min-w-0 flex-1 truncate font-mono">
              {file.path}
            </span>
            <span className="text-code-inline font-mono">
              <span className="text-diff-added-text">+{file.added}</span>{" "}
              <span className="text-diff-removed-text">−{file.removed}</span>
            </span>
          </div>
        ))}
      </div>
      <p className="text-caption text-text-subtle flex items-center gap-2">
        <Kbd>⌘2</Kbd> Open in Review
      </p>
    </Turn>
  );
}

const steps: readonly TourStep[] = [
  {
    name: "Start",
    title: "Write the prompt on the new-session page",
    text: "⌘N opens it. The line under the headline says where the agent runs: the host, the workspace folder, and in place or on a new worktree. Pick the harness in the cards, the model in the chip, and the permission mode (Auto by default). Press ↵ to start.",
    status: "new session · web",
    screen: () => <NewSession />,
  },
  {
    name: "Working",
    title: "The agent works",
    text: "The session goes from Starting to Working, and its glyph moves in the harness's colour. Press ↵ to steer the running turn, ⌘↵ to queue a message for the next turn, or ⌘. to stop.",
    status: "1 working",
    screen: () => <Working />,
  },
  {
    name: "Approval",
    title: "The agent asks before a risky action",
    text: "In Auto mode the agent asks before risky actions only. The session goes to Needs You, the only state with a colour. Approve runs this one command, Always here stops the harness asking for commands like it, and Deny refuses. Answer the card to go on.",
    status: "1 needs you",
    screen: (go) => <NeedsYou onAnswer={() => go(3)} />,
  },
  {
    name: "Review",
    title: "Read the changes, then review",
    text: "When the turn ends, the session goes to Idle. The Changes section lists every file the agent changed. Press ⌘2 to open the session in Review, where you accept the turn and commit.",
    status: "1 idle · 2 files changed",
    screen: () => <Changes />,
  },
];

/** A first agent session, from the prompt to the changes. */
export function FirstSessionFlow() {
  return (
    <StepTour
      label="A first agent session, step by step"
      title="Your first agent session"
      steps={steps}
    />
  );
}
