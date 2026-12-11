/**
 * The panel with no Request open, from `requestsPanelOf`: the Host's Connection State while it
 * is away, reading, a failed read, the empty checkout's hand-off, else how to open one.
 */
import type { RequestsSnapshot } from "@polaris/protocol";
import { EmptyState, PixelAlertIcon, PixelHourglassIcon } from "@polaris/ui";
import { useEffect, useRef } from "react";
import { useCommands } from "../../../../shell/hooks.ts";
import type { Loaded } from "../../data/hooks.tsx";
import type { RequestsSlotProps } from "../slots.ts";
import { EmptyCheckout } from "./EmptyCheckout.tsx";
import { HostAway, useHostFacts } from "./HostAway.tsx";
import { RequestsPanel } from "./panel.ts";

export interface NothingOpenProps extends RequestsSlotProps {
  readonly panel: RequestsPanel;
  readonly snapshot: Loaded<RequestsSnapshot>;
  readonly onNew: () => void;
  readonly onPasteCurl: () => void;
}

const Hourglass = ({
  testId,
  title,
  fact,
}: {
  readonly testId: string;
  readonly title: string;
  readonly fact: string;
}) => (
  <div className="grid flex-1 place-items-center" data-testid={testId}>
    <EmptyState
      icon={<PixelHourglassIcon size={24} className="text-text-strong" />}
      title={title}
      fact={fact}
    />
  </div>
);

export const NothingOpen = (props: NothingOpenProps) => {
  const host = useHostFacts(props.hostKey).label;
  const { snapshot } = props;

  return RequestsPanel.$match(props.panel, {
    HostAway: ({ state }) => <HostAway state={state} host={host} />,
    Reading: () => (
      <Hourglass
        testId="requests-reading"
        title="Reading requests"
        fact="Pick a request once they’re read, start one with +, or paste a curl command"
      />
    ),
    Failed: () => (
      <div className="grid flex-1 place-items-center" data-testid="requests-failed">
        <EmptyState
          icon={<PixelAlertIcon size={24} className="text-text-strong" />}
          title={snapshot.status === "failed" ? snapshot.error.message : "Couldn’t read requests"}
          fact="Requests reads this checkout’s .http files again once its daemon answers"
        />
      </div>
    ),
    EmptyCheckout: () => (
      <div className="grid flex-1 place-items-center p-6">
        <EmptyCheckout {...props} />
      </div>
    ),
    NoRequests: () => (
      <Hourglass
        testId="requests-none-open"
        title="No requests Polaris can read"
        fact="This checkout’s .http files hold none yet. Start one with +, or paste a curl command"
      />
    ),
    NoneOpen: () => (
      <Hourglass
        testId="requests-none-open"
        title="No request open"
        fact="Pick a request, start one with +, or paste a curl command"
      />
    ),
    Workbench: () => null,
  });
};

/** ⌘N in Requests: a new Request in http/requests.http (New session keeps ⌘N elsewhere). */
export const useNewRequestCommand = (onNew: () => void) => {
  const commands = useCommands();
  const latest = useRef(onNew);

  latest.current = onNew;

  useEffect(() => {
    return commands.register({ "requests.new": { run: () => latest.current() } });
  }, [commands]);
};
