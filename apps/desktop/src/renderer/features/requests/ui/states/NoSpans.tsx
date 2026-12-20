/**
 * A Send whose server sent no Spans (DESIGN.md, Requests → States; Paper Q3): only Polaris's own
 * "send · polaris" span came back. "Ask an agent to add tracing" is Traces' setup hand-off: it
 * installs the polaris-tracing skill and starts an agent session in this checkout.
 */
import { Button, Kbd } from "@polaris/ui";
import { commandShortcut } from "../../../../../shared/keymap.ts";
import { useApp, useShellActions } from "../../../../shell/hooks.ts";
import { placementOf } from "../../../traces/model/agentSetup.ts";
import type { RequestsSlotProps } from "../slots.ts";
import { setUpSteps } from "../../../traces/ui/setup/actions.ts";
import {
  runSetUp,
  setupAgentKey,
  setupInputOf,
  useSetupAgent,
} from "../../../traces/ui/setup/agentActions.ts";
import { noSpansLineOf, SetUpLine, setupAgentViewOf } from "../../../traces/ui/setup/agentView.ts";

export const NO_SPANS_LINE =
  "The server sent no spans for this send. If it exports traces, they may still be on their way; if not, an agent can set it up.";

const progressLine = (line: SetUpLine): string | null =>
  SetUpLine.$match(line, {
    None: () => null,
    Installing: () => "Installing the polaris-tracing skill in this workspace’s terminal…",
    Starting: () => "Installed. Starting the agent session…",
    Ended: ({ outcome }) =>
      outcome.kind === "started"
        ? "An agent session is adding tracing in this checkout."
        : outcome.message,
  });

/** The shown session and where a new one beside it works, as Traces' setup takes them. */
const usePlace = ({ at, workspaceId }: RequestsSlotProps) => {
  const model = useApp((s) => s.hostModels[at.hostKey]);
  const session = model?.sessions.get(at.sessionId)?.session ?? null;

  return session === null
    ? null
    : {
        hostKey: at.hostKey,
        workspaceId,
        session,
        placement: placementOf(session, model?.reviewCheckouts.values() ?? []),
      };
};

export interface NoSpansProps extends RequestsSlotProps {
  /** "Open in Traces ⌘5" with the Send's trace; absent where the send pane offers it already. */
  readonly onOpenTraces?: () => void;
}

export const NoSpans = (props: NoSpansProps) => {
  const place = usePlace(props);
  const { selectSession } = useShellActions();
  const key = setupAgentKey(props.at.hostKey, props.at.sessionId);
  // Setup never reads the route; only an ask does.
  const input = setupInputOf(useSetupAgent(key), "start");
  const setUp = noSpansLineOf(input);
  const ended = SetUpLine.$is("Ended")(setUp) ? setUp.outcome : null;
  const started = ended?.kind === "started" ? ended.sessionId : null;
  const line = progressLine(setUp);

  return (
    <div className="flex flex-col gap-3" data-testid="requests-no-spans">
      <p className="text-body text-text-subtle">{NO_SPANS_LINE}</p>
      <div className="flex flex-wrap items-center gap-1">
        <Button
          variant="secondary"
          className="rounded-full"
          disabled={place === null || !setupAgentViewOf(input).canSetUp}
          onClick={() => {
            if (place !== null) void runSetUp(key, setUpSteps(place));
          }}
        >
          Ask an agent to add tracing
        </Button>
        {props.onOpenTraces === undefined ? null : (
          <Button variant="ghost" className="rounded-full" onClick={props.onOpenTraces}>
            Open in Traces <Kbd variant="plain">{commandShortcut("view.traces")}</Kbd>
          </Button>
        )}
      </div>
      {line === null ? null : (
        <p role="status" className="text-caption text-text-subtle">
          {line}
          {ended?.kind !== "failed" || ended.fix === null ? null : (
            <span className="text-text-faint block" data-testid="requests-setup-fix">
              {ended.fix}
            </span>
          )}
          {started === null ? null : (
            <Button
              variant="ghost"
              size="xs"
              className="ml-1"
              onClick={() => selectSession({ hostKey: props.at.hostKey, sessionId: started })}
            >
              Open agent session
            </Button>
          )}
        </p>
      )}
    </div>
  );
};
