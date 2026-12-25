/**
 * The Browser tab's body in Output (DESIGN.md, Output → Browser; Paper "Browser (ENG-615)" B1–B3),
 * or, while the Browser is in a window of its own (ADR 0170), where it went and how to get it back.
 */
import type { SessionId, WorkspaceId } from "@polaris/protocol";
import { Button, type Harness, IconButton, PopOutIcon } from "@polaris/ui";
import type { BrowserAbout, BrowserPickResult } from "../../../shared/browserContract.ts";
import { OutputEmpty } from "../../shell/OutputEmpty.tsx";
import { polaris } from "../bridge.ts";
import { browserKey } from "./feed.ts";
import { PlaceView, usePlace } from "./out.ts";
import { BrowserBody, TabStrip, useBrowserView } from "./parts.tsx";

export interface BrowserPaneProps {
  readonly hostKey: string;
  readonly workspaceId: WorkspaceId;
  readonly sessionId: SessionId;
  readonly harness: Harness | null;
  readonly sessionTitle: string;
  /** The Host's name, for the empty state ("Host addresses load from Vega Studio"). */
  readonly hostLabel: string;
  /** Adds a picked element to the next message; null when the Host can't stage attachments. */
  readonly onPicked: ((result: BrowserPickResult) => void) | null;
}

/** Pops the session's Browser out, or brings its window forward once it is. */
const popOut = (props: BrowserPaneProps) => {
  const { hostKey, sessionId, workspaceId, harness, sessionTitle, hostLabel, onPicked } = props;
  const about: BrowserAbout = { sessionTitle, harness, hostLabel, canAttach: onPicked !== null };

  void polaris().request("browser.popOut", { hostKey, sessionId, workspaceId, about });
};

export const BrowserEmpty = ({ hostLabel }: Pick<BrowserPaneProps, "hostLabel">) => (
  <OutputEmpty
    testId="browser-empty"
    title="Open a host address, like localhost:3000"
    fact={`Host addresses load from ${hostLabel}; other URLs from this Mac.`}
  />
);

const Here = (props: BrowserPaneProps) => {
  const { hostKey, workspaceId, sessionId, harness, hostLabel, onPicked } = props;
  const at = { hostKey, sessionId };
  const view = useBrowserView(at);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="browser">
      {view.listed ? (
        <div className="flex h-9 shrink-0 items-center gap-0.5 overflow-hidden px-2 pt-1">
          <TabStrip view={view} at={at} harness={harness} />
        </div>
      ) : null}
      <BrowserBody
        view={view}
        at={at}
        workspaceId={workspaceId}
        harness={harness}
        onPicked={onPicked}
        end={
          <IconButton
            size="sm"
            label="Pop out"
            icon={<PopOutIcon size={14} />}
            onClick={() => popOut(props)}
            data-testid="browser-pop-out"
          />
        }
        empty={<BrowserEmpty hostLabel={hostLabel} />}
      />
    </div>
  );
};

const Out = (props: BrowserPaneProps) => {
  const { hostKey, sessionId } = props;

  return (
    <OutputEmpty
      testId="browser-out"
      icon={<PopOutIcon size={24} className="text-text-strong" />}
      title="This session's browser is in its own window"
      fact="Its tabs stay open when you bring it back."
      action={
        <div className="flex gap-2">
          <Button
            variant="ghost"
            onClick={() => void polaris().request("browser.bringBack", { hostKey, sessionId })}
          >
            Bring back
          </Button>
          <Button onClick={() => popOut(props)}>Show window</Button>
        </div>
      }
    />
  );
};

export const BrowserPane = (props: BrowserPaneProps) =>
  PlaceView.$match(usePlace(browserKey(props.hostKey, props.sessionId)), {
    NotReady: () => <div className="flex-1" />,
    Here: () => <Here {...props} />,
    Out: () => <Out {...props} />,
  });
