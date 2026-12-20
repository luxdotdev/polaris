/**
 * The risk panel's view for a subject (`riskPanelOf`), read by the card and its foot alike. A
 * conversation the view no longer shows is closed, so it never snaps back on a later summary.
 */
import { useEffect } from "react";
import { type ReviewSlotProps, subjectKey as keyOf } from "../../review/index.ts";
import { useAsks } from "../data/actions.ts";
import { useCanSummarise } from "../data/request.ts";
import { useRisk } from "../data/riskStore.ts";
import { setChatting, useChatting } from "../data/ui.ts";
import { RiskPanel, riskPanelOf, waitCauseOf } from "./panelView.ts";

export const useRiskPanel = (props: ReviewSlotProps) => {
  const key = keyOf(props.subject);
  const state = useRisk(key);
  const capable = useCanSummarise(props);
  const chatting = useChatting(key);
  const asked = useAsks(state.kind === "ready" ? state.summary.id : null).length > 0;
  const head = props.checkout === null ? null : { head: props.checkout.checkout.head };
  const wait = waitCauseOf(props.subject.kind, head);
  const view = riskPanelOf({ state, capable: capable.ok, wait, chatting, asked });
  const shown = RiskPanel.$is("Chatting")(view);

  useEffect(() => {
    if (chatting && !shown) setChatting(key, false);
  }, [key, chatting, shown]);

  return { key, view, host: capable.host };
};
