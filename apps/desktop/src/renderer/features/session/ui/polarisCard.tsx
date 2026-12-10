/**
 * A Polaris Subagent's card read from its own session's feed (ADR 0143): the parent's roster
 * entry says who and how it is; its transcript lives in its own event log.
 */
import type { SessionId } from "@polaris/protocol";
import { type ReactNode, useMemo } from "react";
import { useDeveloperModeOn } from "../../settings/developerModeSync.ts";
import { useHostAway, useSession } from "../hooks.ts";
import { polarisCard, polarisFeed } from "../model/polarisCard.ts";
import type { SubagentCard } from "../model/subagents.ts";

const NO_LIVE = new Map();

/** The card with the Subagent's own transcript and its feed's phase, kept current while open. */
export const usePolarisCard = (hostKey: string, session: SessionId, card: SubagentCard) => {
  const model = useSession(hostKey, session);
  const { state } = useHostAway(hostKey);
  const inspectFolded = useDeveloperModeOn();
  const { subagent } = card;
  const { turns } = model;
  const feed = polarisFeed(model, state);

  return useMemo(
    () => polarisCard({ subagent, items: [], live: NO_LIVE }, turns, inspectFolded, feed),
    [subagent, turns, inspectFolded, feed]
  );
};

/** Renders `children` with the Polaris Subagent's own card in place of the roster's. */
export const WithPolarisCard = ({
  hostKey,
  session,
  card,
  children,
}: {
  readonly hostKey: string;
  readonly session: SessionId;
  readonly card: SubagentCard;
  readonly children: (card: SubagentCard) => ReactNode;
}) => children(usePolarisCard(hostKey, session, card));
