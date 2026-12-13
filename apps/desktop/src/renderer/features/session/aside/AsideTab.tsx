/** Output's Aside tab button: shown where the Host answers Asides, or the session has some. */
import { hueVar, type TintHue } from "@polaris/ui";
import type { SessionId } from "@polaris/protocol";
import { hasCapability, useHost, useSession } from "../hooks.ts";
import { uiKey } from "../state.ts";
import { OutputTab } from "../ui/SubagentOutput.tsx";
import { useAsideUi } from "./state.ts";
import { pickAside } from "./requests.ts";
import { useAsideView } from "./useView.ts";

/** Whether the session's Output offers the Aside tab. */
export const useAsideTabVisible = (hostKey: string, sessionId: SessionId): boolean => {
  const host = useHost(hostKey);
  const asides = useSession(hostKey, sessionId).asides ?? [];
  const refused = useAsideUi(uiKey(hostKey, sessionId)).refusal !== null;

  return hasCapability(host, "session.asides") || asides.length > 0 || refused;
};

export const AsideOutputTab = ({
  hostKey,
  sessionId,
  on,
  harness,
}: {
  readonly hostKey: string;
  readonly sessionId: SessionId;
  readonly on: boolean;
  readonly harness: TintHue;
}) => {
  const visible = useAsideTabVisible(hostKey, sessionId);
  // A dot only while the host streams the answer: held while it's away (`view.ts`).
  const live = useAsideView(hostKey, sessionId).view.activity === "live";

  if (!visible) return null;

  return (
    <OutputTab id="aside" on={on} onClick={() => pickAside(hostKey, sessionId)}>
      Aside
      {live && !on ? (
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
