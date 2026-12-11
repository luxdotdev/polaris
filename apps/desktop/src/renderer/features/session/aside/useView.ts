/** The Aside view (`view.ts`) from the stores: every place that shows the Aside reads this. */
import type { SessionId } from "@polaris/protocol";
import { hasCapability, useHost, useSession } from "../hooks.ts";
import { uiKey } from "../state.ts";
import { asideView, awayText } from "./model.ts";
import { askingOf, type AsideTarget, useAsideAsk } from "./requests.ts";
import { useAsideUi } from "./state.ts";
import { asideViewOf } from "./view.ts";

export const useAsideView = (hostKey: string, sessionId: SessionId) => {
  const host = useHost(hostKey);
  const hostLabel = host?.label ?? "this host";
  const away = awayText(host?.status.state ?? "offline", hostLabel);
  const asides = useSession(hostKey, sessionId).asides ?? [];
  const key = uiKey(hostKey, sessionId);
  const ui = useAsideUi(key);
  const ask = useAsideAsk(key);
  const model = asideView(asides);
  const cleared = model.history.find((a) => a.id === ui.viewing) ?? null;

  const view = asideViewOf({
    away,
    capable: hasCapability(host, "session.asides"),
    answering: model.answering !== null,
    asking: askingOf(ask, asides),
    viewing: ui.viewing === null ? "open" : cleared === null ? "gone" : "cleared",
    refusal: ui.refusal !== null,
  });

  const target: AsideTarget = { hostKey, sessionId, hostLabel };

  return { view, model, cleared, ui, key, target };
};
