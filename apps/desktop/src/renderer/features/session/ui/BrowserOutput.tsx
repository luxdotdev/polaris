/**
 * Output's Browser tab, after Changes (Paper "Browser (ENG-615)"): the tab with its activity
 * dot, and its body for the session's Workspace and Host.
 */
import type { SessionId, WorkspaceId } from "@polaris/protocol";
import { type Harness, hueVar } from "@polaris/ui";
import { useApp } from "../../../shell/hooks.ts";
import { hasClientCapability } from "../../bridge.ts";
import { attachPick, BrowserPane, useBrowserUi } from "../../browser/index.ts";
import { hasCapability, useHost } from "../hooks.ts";
import { pickBrowser } from "../output/browser.ts";
import { uiKey } from "../state.ts";
import { OutputTab } from "./SubagentOutput.tsx";

export const BrowserOutputTab = ({
  hostKey,
  sessionId,
  on,
  harness,
}: {
  readonly hostKey: string;
  readonly sessionId: string;
  readonly on: boolean;
  readonly harness: Harness | null;
}) => {
  const { dot } = useBrowserUi(uiKey(hostKey, sessionId));

  if (!hasClientCapability("browser")) return null;

  return (
    <OutputTab id="browser" on={on} onClick={() => pickBrowser(hostKey, sessionId)}>
      Browser
      {dot && !on ? (
        <span
          className="size-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: hueVar(harness ?? "starlight") }}
          aria-label="An agent opened a tab"
          data-testid="browser-activity"
        />
      ) : null}
    </OutputTab>
  );
};

export const SessionBrowser = ({
  hostKey,
  sessionId,
  workspaceId,
  harness,
}: {
  readonly hostKey: string;
  readonly sessionId: SessionId;
  readonly workspaceId: WorkspaceId;
  readonly harness: Harness | null;
}) => {
  const hostLabel = useApp((s) => s.hosts.find((h) => h.key === hostKey)?.label ?? "the host");
  const canAttach = hasCapability(useHost(hostKey), "attachments.stage");

  const sessionTitle = useApp(
    (s) => s.hostModels[hostKey]?.sessions.get(sessionId)?.session.title || "Untitled session"
  );

  if (!hasClientCapability("browser")) return null;

  return (
    <BrowserPane
      hostKey={hostKey}
      workspaceId={workspaceId}
      sessionId={sessionId}
      harness={harness}
      hostLabel={hostLabel}
      sessionTitle={sessionTitle}
      onPicked={
        canAttach ? (pick) => void attachPick({ hostKey, workspaceId, sessionId }, pick) : null
      }
    />
  );
};
