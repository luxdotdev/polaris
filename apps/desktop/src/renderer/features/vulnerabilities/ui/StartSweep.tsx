/**
 * Start a sweep (Paper V5's card, the header's button, "Sweep what's unchecked"): what to sweep,
 * which runner, then a new agent session in the Workspace directory with the sweep prompt.
 */
import type { Sweep } from "@polaris/protocol";
import {
  Button,
  ChevronDownIcon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@polaris/ui";
import { useMemo, useState } from "react";
import { Placement } from "../../../commands.ts";
import { useApp, useShellActions } from "../../../shell/hooks.ts";
import { startAgent } from "../../traces/ui/setup/actions.ts";
import { sweepPrompt, WHOLE_WORKSPACE } from "../model/coverage.ts";
import type { VulnerabilitiesAt } from "../model/feed.ts";
import { defaultRunner, type RunnerChoice, runnerChoices } from "../model/start.ts";
import { Hue, KICKER } from "./bits.tsx";

const useRunnerChoices = (at: VulnerabilitiesAt) => {
  const model = useApp((s) => s.hostModels[at.hostKey]);

  return useMemo(
    () =>
      model === undefined
        ? []
        : runnerChoices(
            [...model.sessions.values()].map((e) => e.session),
            at.workspaceId,
            new Set([...model.reviewCheckouts.values()].map((c) => c.path))
          ),
    [model, at.workspaceId]
  );
};

const RunnerPicker = ({
  choices,
  picked,
  onPick,
}: {
  readonly choices: ReadonlyArray<RunnerChoice>;
  readonly picked: RunnerChoice;
  readonly onPick: (choice: RunnerChoice) => void;
}) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button data-testid="sweep-runner">
        <Hue harness={picked.harness} />
        {picked.key}
        <ChevronDownIcon size={12} />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start">
      {choices.map((c) => (
        <DropdownMenuItem key={c.key} onSelect={() => onPick(c)}>
          <Hue harness={c.harness} />
          {c.key}
        </DropdownMenuItem>
      ))}
    </DropdownMenuContent>
  </DropdownMenu>
);

type Started = { readonly kind: "started" } | { readonly kind: "failed" } | null;

export const StartSweepForm = ({
  at,
  sweeps,
  initialScope,
  testId = "start-sweep",
}: {
  readonly at: VulnerabilitiesAt;
  readonly sweeps: ReadonlyArray<Sweep>;
  readonly initialScope: string;
  readonly testId?: string;
}) => {
  const choices = useRunnerChoices(at);
  const { startNewSessionIn } = useShellActions();
  const [scope, setScope] = useState(initialScope);
  const [picked, setPicked] = useState<RunnerChoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState<Started>(null);
  const runner = picked ?? defaultRunner(choices, sweeps);

  const start = async () => {
    if (runner === null) return startNewSessionIn(at.hostKey, at.workspaceId);
    setBusy(true);

    const sessionId = await startAgent(
      {
        hostKey: at.hostKey,
        workspaceId: at.workspaceId,
        session: runner.template,
        placement: Placement.InPlace(),
      },
      sweepPrompt(scope.trim() === "" ? WHOLE_WORKSPACE : scope.trim())
    );

    setBusy(false);
    setStarted(sessionId === null ? { kind: "failed" } : { kind: "started" });
  };

  return (
    <div className="flex flex-col gap-3" data-testid={testId}>
      <label className="flex flex-col gap-1.5">
        <span className={KICKER}>What to sweep</span>
        <input
          value={scope}
          onChange={(event) => setScope(event.target.value)}
          placeholder="The whole workspace"
          aria-label="What to sweep"
          className="bg-well ring-hairline focus:ring-starlight text-code-inline text-text-default placeholder:text-text-faint rounded-control h-8 px-2.5 font-mono ring-1 outline-none ring-inset focus:ring-2"
        />
      </label>
      <div className="flex items-center gap-2">
        {runner === null ? (
          <span className="text-caption text-text-subtle">
            No agent session in this workspace yet: start one, and ask it to sweep.
          </span>
        ) : (
          <RunnerPicker choices={choices} picked={runner} onPick={setPicked} />
        )}
        <Button
          variant="primary"
          className="ml-auto"
          disabled={busy}
          data-testid="start-sweep-button"
          onClick={() => void start()}
        >
          {runner === null ? "New session" : "Start a sweep"}
        </Button>
      </div>
      {started === null ? null : (
        <p role="status" className="text-caption text-text-subtle">
          {started.kind === "started"
            ? "A new agent session is sweeping. It shows under Sweeps once it starts."
            : "The agent session didn’t start."}
        </p>
      )}
    </div>
  );
};

/** The header's "Start a sweep", and "Sweep what's unchecked" opening it with those parts. */
export const StartSweepButton = ({
  at,
  sweeps,
  scope,
  open,
  onOpenChange,
}: {
  readonly at: VulnerabilitiesAt;
  readonly sweeps: ReadonlyArray<Sweep>;
  readonly scope: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) => (
  <Popover open={open} onOpenChange={onOpenChange}>
    <PopoverTrigger asChild>
      <Button variant="primary" size="sm" data-testid="vulnerabilities-start-sweep">
        Start a sweep
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" className="w-[380px] p-3.5">
      <StartSweepForm key={scope} at={at} sweeps={sweeps} initialScope={scope} />
    </PopoverContent>
  </Popover>
);
