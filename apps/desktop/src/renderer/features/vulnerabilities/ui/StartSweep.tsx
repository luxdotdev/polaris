/**
 * Start a sweep (Paper V5's card, the header's button, "Sweep what's unchecked"): what to sweep,
 * which runner, then a new agent session in the Workspace directory with the sweep prompt.
 */
import {
  DEFAULT_PERMISSION_MODE,
  type HarnessKind,
  permissionModeFor,
  type PermissionMode,
  type Sweep,
} from "@polaris/protocol";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@polaris/ui";
import { useMemo, useState } from "react";
import { Commands, newSessionId, Placement } from "../../../commands.ts";
import { useApp, useShellActions } from "../../../shell/hooks.ts";
import {
  defaultHarness,
  HarnessChip,
  type HarnessOption,
  lastUsedOf,
  type ModelChoice,
  NoHarnessChip,
  useAvailability,
} from "../../harness/index.ts";
import { send } from "../../session/dispatch.ts";
import { hasCapability, useHost } from "../../session/hooks.ts";
import { permissionModesOn, startingMode } from "../../session/model/intent.ts";
import { withSavedModels } from "../../settings/index.ts";
import { useHostSessionDefaults } from "../../settings/store.ts";
import { sweepPrompt, WHOLE_WORKSPACE } from "../model/coverage.ts";
import type { VulnerabilitiesAt } from "../model/feed.ts";
import { runnerChoices, type SweepRunner, sweepRunner } from "../model/start.ts";
import { KICKER } from "./bits.tsx";

type Models = Readonly<Partial<Record<string, ModelChoice | null>>>;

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

/** The Host's default Harness for a Sweep when this Workspace has no session yet. */
const useFallbackHarness = (hostKey: string, options: ReadonlyArray<HarnessOption>) => {
  const sessions = useApp((s) => s.hostModels[hostKey]?.sessions);

  return defaultHarness(
    options,
    lastUsedOf([...(sessions?.values() ?? [])].map(({ session }) => session))
  );
};

/** The mode a Sweep starts in: its template session's, else what a new session would get. */
const usePermissionMode = (
  hostKey: string,
  runner: SweepRunner | null,
  options: ReadonlyArray<HarnessOption>
): PermissionMode => {
  const host = useHost(hostKey);
  const defaults = useHostSessionDefaults(hostKey);

  if (runner === null) return DEFAULT_PERMISSION_MODE;

  if (runner.template !== null) return runner.template.permissionMode;
  const capabilities = host?.status.capabilities ?? [];
  const option = options.find((o) => o.kind === runner.harness);

  return startingMode({
    wanted: permissionModeFor(
      defaults[runner.harness]?.permissionMode ?? DEFAULT_PERMISSION_MODE,
      capabilities
    ),
    offered: permissionModesOn(capabilities, option?.permissionModes),
    harnessName: option?.name ?? runner.harness,
  }).mode;
};

type Started = { readonly kind: "started" } | { readonly kind: "failed" } | null;

export const StartSweepForm = ({
  at,
  sweeps,
  initialScope,
  testId = "start-sweep",
  disabled = false,
}: {
  readonly at: VulnerabilitiesAt;
  readonly sweeps: ReadonlyArray<Sweep>;
  readonly initialScope: string;
  readonly testId?: string;
  /** The Host is away: nothing can start until it is back. */
  readonly disabled?: boolean;
}) => {
  const choices = useRunnerChoices(at);
  const { startNewSessionIn } = useShellActions();
  const host = useHost(at.hostKey);
  const { options, loading } = useAvailability(at.hostKey);
  const fallback = useFallbackHarness(at.hostKey, options);
  const defaults = useHostSessionDefaults(at.hostKey);
  const [scope, setScope] = useState(initialScope);
  const [harness, setHarness] = useState<HarnessKind | null>(null);
  const [models, setModels] = useState<Models>({});
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState<Started>(null);

  const runner = sweepRunner({
    choices,
    sweeps,
    picked: harness,
    models,
    saved: withSavedModels<Models>({}, defaults),
    fallback,
  });

  const permissionMode = usePermissionMode(at.hostKey, runner, options);

  const start = async () => {
    if (runner === null) return startNewSessionIn(at.hostKey, at.workspaceId);
    setBusy(true);

    const ok = await send(
      at.hostKey,
      Commands.StartSession({
        sessionId: newSessionId(),
        workspaceId: at.workspaceId,
        harness: runner.harness,
        placement: Placement.InPlace(),
        permissionMode,
        model: runner.model?.model ?? null,
        effort: runner.model?.effort ?? null,
        serviceTier: runner.model?.serviceTier ?? null,
        prompt: sweepPrompt(scope.trim() === "" ? WHOLE_WORKSPACE : scope.trim()),
        attachments: [],
      }),
      "Couldn't start the agent session"
    );

    setBusy(false);
    setStarted({ kind: ok ? "started" : "failed" });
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
          <NoHarnessChip loading={loading} />
        ) : (
          <HarnessChip
            key={runner.harness}
            hostKey={at.hostKey}
            harness={runner.harness}
            model={runner.model?.model ?? null}
            effort={runner.model?.effort ?? null}
            serviceTier={runner.model?.serviceTier ?? null}
            fastAvailable={hasCapability(host, "session.service-tier")}
            onModel={(next) => setModels({ ...models, [runner.harness]: next })}
            harnesses={{ onPick: (o) => setHarness(o.kind), verb: (o) => o.name }}
          />
        )}
        <Button
          variant="primary"
          className="ml-auto"
          disabled={busy || disabled}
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
  disabled,
  onOpenChange,
}: {
  readonly at: VulnerabilitiesAt;
  readonly sweeps: ReadonlyArray<Sweep>;
  readonly scope: string;
  readonly open: boolean;
  readonly disabled: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) => (
  <Popover open={open} onOpenChange={onOpenChange}>
    <PopoverTrigger asChild>
      <Button
        variant="primary"
        size="sm"
        disabled={disabled}
        data-testid="vulnerabilities-start-sweep"
      >
        Start a sweep
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" className="w-[380px] p-3.5">
      <StartSweepForm key={scope} at={at} sweeps={sweeps} initialScope={scope} />
    </PopoverContent>
  </Popover>
);
