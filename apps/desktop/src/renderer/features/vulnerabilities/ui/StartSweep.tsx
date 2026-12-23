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
import { Match } from "effect";
import { useState } from "react";
import { Commands, newSessionId, Placement } from "../../../commands.ts";
import { useApp, useShellActions } from "../../../shell/hooks.ts";
import {
  HarnessChip,
  type HarnessOption,
  type ModelChoice,
  AvailabilityCheck,
  NoHarnessChip,
  useAvailability,
  useHeldDefault,
} from "../../harness/index.ts";
import { send } from "../../session/dispatch.ts";
import { hasCapability, useHost } from "../../session/hooks.ts";
import { permissionModesOn, startingMode } from "../../session/model/intent.ts";
import { withDaybreak } from "../../harness/model/daybreak.ts";
import { withSavedModels } from "../../settings/index.ts";
import { useHostSessionDefaults } from "../../settings/store.ts";
import { sweepPrompt, WHOLE_WORKSPACE } from "../model/coverage.ts";
import type { VulnerabilitiesAt } from "../model/feed.ts";
import {
  defaultRunner,
  type RunnerChoice,
  runnerChoices,
  type SweepRunner,
  sweepRunner,
} from "../model/start.ts";
import {
  forgetSettledSweepStart,
  resetSweepStart,
  runSweepStart,
  startSweepViewOf,
  SweepPrimary,
  SweepStatus,
  useSweepStart,
} from "../model/sweepStart.ts";
import { KICKER } from "./bits.tsx";

type Models = Readonly<Partial<Record<string, ModelChoice | null>>>;

interface Runners {
  /** The sweeps the default is chosen against: one arriving doesn't move it either. */
  readonly sweeps: ReadonlyArray<Sweep>;
  readonly choices: ReadonlyArray<RunnerChoice>;
  /** The Host's default Harness for a Sweep when this Workspace has no session yet. */
  readonly fallback: HarnessKind | null;
}

/**
 * The runners and fallback a form opens on, held from the first that can start a Sweep, as
 * `useHeldDefault` holds them: agents working here never move an untouched default (ENG-1729).
 */
const useHeldRunners = (
  at: VulnerabilitiesAt,
  options: ReadonlyArray<HarnessOption>,
  sweeps: ReadonlyArray<Sweep>
): Runners => {
  const model = useApp((s) => s.hostModels[at.hostKey]);
  const key = `${at.hostKey} ${at.workspaceId}`;
  const [held, setHeld] = useState<(Runners & { readonly key: string }) | null>(null);
  const { harness: fallback } = useHeldDefault(at.hostKey, options);

  if (held?.key === key) return held;

  const choices =
    model === undefined
      ? []
      : runnerChoices(
          [...model.sessions.values()].map((e) => e.session),
          at.workspaceId,
          new Set([...model.reviewCheckouts.values()].map((c) => c.path))
        );

  const next = { key, sweeps, choices, fallback };

  if (model !== undefined && (defaultRunner(choices, sweeps) !== null || fallback !== null))
    setHeld(next);

  return next;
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

const primaryLabel = (primary: SweepPrimary) =>
  SweepPrimary.$match(primary, {
    Checking: () => "Start a sweep",
    NewSession: () => "New session",
    Start: () => "Start a sweep",
    Starting: () => "Starting…",
    Started: () => "Sweep started",
  });

const primaryDisabled = (primary: SweepPrimary) =>
  SweepPrimary.$match(primary, {
    Checking: () => true,
    NewSession: ({ disabled }) => disabled,
    Start: ({ disabled }) => disabled,
    Starting: () => true,
    Started: () => true,
  });

const statusLine = (status: SweepStatus) =>
  SweepStatus.$match(status, {
    None: () => null,
    Started: () => "A new agent session is sweeping. It shows under Sweeps once it starts.",
    Failed: () => "The agent session didn’t start.",
  });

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
  const { startNewSessionIn } = useShellActions();
  const host = useHost(at.hostKey);
  const { options, check } = useAvailability(at.hostKey);
  const held = useHeldRunners(at, options, sweeps);
  const defaults = useHostSessionDefaults(at.hostKey);
  const [scope, setScope] = useState(initialScope);
  const [harness, setHarness] = useState<HarnessKind | null>(null);
  const [models, setModels] = useState<Models>({});
  const start = useSweepStart(at);

  const runner = sweepRunner({
    choices: held.choices,
    sweeps: held.sweeps,
    picked: harness,
    models,
    saved: withSavedModels<Models>({}, defaults, {
      daybreak: hasCapability(host, "session.daybreak"),
    }),
    fallback: held.fallback,
  });

  const permissionMode = usePermissionMode(at.hostKey, runner, options);

  const view = startSweepViewOf({
    start,
    hasRunner: runner !== null,
    checking: AvailabilityCheck.$is("Checking")(check),
    away: disabled,
  });

  const line = statusLine(view.status);

  const startSweep = (chosen: SweepRunner) => {
    const sessionId = newSessionId();

    const command = Commands.StartSession(
      withDaybreak(
        {
          sessionId,
          workspaceId: at.workspaceId,
          harness: chosen.harness,
          placement: Placement.InPlace(),
          permissionMode,
          model: chosen.model?.model ?? null,
          effort: chosen.model?.effort ?? null,
          serviceTier: chosen.model?.serviceTier ?? null,
          prompt: sweepPrompt(scope.trim() === "" ? WHOLE_WORKSPACE : scope.trim()),
          attachments: [],
        },
        chosen.model?.daybreak
      )
    );

    void runSweepStart(at, async () =>
      (await send(at.hostKey, command, "Couldn't start the agent session"))
        ? { ok: true, value: sessionId }
        : { ok: false, error: null }
    );
  };

  const onPrimary = () =>
    Match.value(view.primary).pipe(
      Match.tag("NewSession", () => startNewSessionIn(at.hostKey, at.workspaceId)),
      Match.tag("Start", () => {
        if (runner !== null) startSweep(runner);
      }),
      Match.orElse(() => undefined)
    );

  /** Another scope or runner is a new start: a settled one stops speaking for the form. */
  const changed = () => resetSweepStart(at);

  return (
    <div className="flex flex-col gap-3" data-testid={testId}>
      <label className="flex flex-col gap-1.5">
        <span className={KICKER}>What to sweep</span>
        <input
          value={scope}
          onChange={(event) => {
            setScope(event.target.value);
            changed();
          }}
          placeholder="The whole workspace"
          aria-label="What to sweep"
          className="bg-well ring-hairline focus:ring-starlight text-code-inline text-text-default placeholder:text-text-faint rounded-control h-8 px-2.5 font-mono ring-1 outline-none ring-inset focus:ring-2"
        />
      </label>
      <div className="flex items-center gap-2">
        {runner === null ? (
          <NoHarnessChip check={check} />
        ) : (
          <HarnessChip
            key={runner.harness}
            hostKey={at.hostKey}
            harness={runner.harness}
            model={runner.model?.model ?? null}
            effort={runner.model?.effort ?? null}
            serviceTier={runner.model?.serviceTier ?? null}
            daybreak={runner.model?.daybreak}
            fastAvailable={hasCapability(host, "session.service-tier")}
            onModel={(next) => {
              setModels({ ...models, [runner.harness]: next });
              changed();
            }}
            harnesses={{
              onPick: (o) => {
                setHarness(o.kind);
                changed();
              },
              verb: (o) => o.name,
            }}
          />
        )}
        <Button
          variant="primary"
          className="ml-auto"
          disabled={primaryDisabled(view.primary)}
          data-testid="start-sweep-button"
          onClick={onPrimary}
        >
          {primaryLabel(view.primary)}
        </Button>
      </div>
      {line === null ? null : (
        <p role="status" className="text-caption text-text-subtle">
          {line}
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
  <Popover
    open={open}
    onOpenChange={(next) => {
      if (!next) forgetSettledSweepStart(at);
      onOpenChange(next);
    }}
  >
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
      <StartSweepForm
        key={scope}
        at={at}
        sweeps={sweeps}
        initialScope={scope}
        disabled={disabled}
      />
    </PopoverContent>
  </Popover>
);
