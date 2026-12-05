/** Output's Aside tab button: shown where the Host answers Asides, or the session has some. */
import { hueVar, type TintHue } from "@polaris/ui";
import type { SessionId } from "@polaris/protocol";
import { hasCapability, useHost, useSession } from "../hooks.ts";
import { uiKey } from "../state.ts";
import { OutputTab } from "../ui/SubagentOutput.tsx";
import { asideView } from "./model.ts";
import { setAsideShown } from "./state.ts";

/** Whether the session's Output offers the Aside tab. */
export const useAsideTabVisible = (hostKey: string, sessionId: SessionId): boolean => {
  const host = useHost(hostKey);
  const asides = useSession(hostKey, sessionId).asides ?? [];

  return hasCapability(host, "session.asides") || asides.length > 0;
};

export const AsideOutputTab = ({
  hostKey,
  sessionId,
  on,
  harness,
  onPick,
}: {
  readonly hostKey: string;
  readonly sessionId: SessionId;
  readonly on: boolean;
  readonly harness: TintHue;
  /** Leaves the other tabs. */
  readonly onPick: () => void;
}) => {
  const visible = useAsideTabVisible(hostKey, sessionId);
  const answering = asideView(useSession(hostKey, sessionId).asides ?? []).answering !== null;

  if (!visible) return null;

  return (
    <OutputTab
      id="aside"
      on={on}
      onClick={() => {
        onPick();
        setAsideShown(uiKey(hostKey, sessionId), true);
      }}
    >
      Aside
      {answering && !on ? (
        <span
          className="size-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: hueVar(harness) }}
          aria-label="Answering"
          data-testid="aside-activity"
        />
      ) : null}
    </OutputTab>
  );
};
