/**
 * The empty state's primary block (Paper T4, left): "Set up tracing with an agent" installs the
 * polaris-tracing skill bundled with the Host's Daemon and starts an agent session; Node instrumentation is a setting.
 */
import {
  type AgentSession,
  harnessEntry,
  type SessionId,
  type SessionPlacement,
} from "@polaris/protocol";
import { Button } from "@polaris/ui";
import { useShellActions } from "../../../../shell/hooks.ts";
import { setUpSteps } from "./actions.ts";
import { runSetUp, useSetupAgentView } from "./agentActions.ts";
import { SetUpLine } from "./agentView.ts";

const lineOf = (line: SetUpLine) =>
  SetUpLine.$match(line, {
    None: () => null,
    Installing: () => "Installing the skill on this host…",
    Starting: () => "Installed. Starting the agent session…",
    Ended: ({ outcome }) =>
      outcome.kind === "started"
        ? "An agent session is setting up tracing in this checkout."
        : outcome.message,
  });

const outcomeOf = (line: SetUpLine) => (SetUpLine.$is("Ended")(line) ? line.outcome : null);

const Started = ({ hostKey, sessionId }: { hostKey: string; sessionId: SessionId }) => {
  const { selectSession } = useShellActions();

  return (
    <Button variant="ghost" size="xs" onClick={() => selectSession({ hostKey, sessionId })}>
      Open agent session
    </Button>
  );
};

export const SetUpWithAgent = ({
  hostKey,
  workspaceId,
  session,
  placement,
  onInstrument,
}: {
  readonly hostKey: string;
  readonly workspaceId: string;
  /** Null while the session's feed hasn't arrived; the button waits for it. */
  readonly session: AgentSession | null;
  readonly placement: SessionPlacement | null;
  /** Opens Settings → Traces for this Workspace; null on Daemons without `traces.settings`. */
  readonly onInstrument: (() => void) | null;
}) => {
  const { key, view } = useSetupAgentView(hostKey, session);
  const line = lineOf(view.setUp);
  const ended = outcomeOf(view.setUp);
  const harness = session === null ? undefined : harnessEntry(session.harness)?.name;

  return (
    <section
      className="border-hairline bg-surface-sunken rounded-card flex flex-col gap-3 border p-4"
      data-testid="traces-setup-agent"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-label text-text-strong font-medium">Set up tracing with an agent</h3>
        <span className="text-code-inline text-text-faint font-mono">polaris-tracing skill</span>
      </div>
      <p className="text-caption text-text-subtle">
        Installs the copy bundled with this host’s daemon for {harness ?? "Claude Code and Codex"},
        then starts {harness === undefined ? "an agent session" : `a ${harness} session`} that adds
        OpenTelemetry here, reading the endpoint from the environment.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          disabled={!view.canSetUp || session === null || placement === null}
          onClick={() => {
            if (session !== null && placement !== null)
              void runSetUp(key, setUpSteps({ hostKey, workspaceId, session, placement }));
          }}
        >
          {ended?.kind === "failed" ? "Try again" : "Set up tracing"}
        </Button>
        {onInstrument === null ? null : (
          <Button variant="ghost" className="border-hairline border" onClick={onInstrument}>
            Instrument Node automatically
          </Button>
        )}
      </div>
      {line === null ? null : (
        <div className="flex items-center gap-2" role="status" data-testid="traces-setup-progress">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <p className="text-caption text-text-subtle">{line}</p>
            {ended?.kind !== "failed" || ended.fix === null ? null : (
              <p className="text-caption text-text-faint" data-testid="traces-setup-fix">
                {ended.fix}
              </p>
            )}
          </div>
          {ended?.kind === "started" ? (
            <Started hostKey={hostKey} sessionId={ended.sessionId} />
          ) : null}
        </div>
      )}
    </section>
  );
};
