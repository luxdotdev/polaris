/**
 * A Polaris Subagent's card read from its own session's feed (ADR 0143): the parent's roster
 * entry says who and how it is; its transcript lives in its own event log.
 */
import type { SessionId } from "@polaris/protocol";
import { type ReactNode, useMemo } from "react";
import { useDeveloperModeOn } from "../../settings/developerModeSync.ts";
import { useSession } from "../hooks.ts";
import { polarisCard } from "../model/polarisCard.ts";
import type { SubagentCard } from "../model/subagents.ts";

const NO_LIVE = new Map();

/** The card with the Subagent's own transcript, kept current while its feed is open. */
export const usePolarisCard = (hostKey: string, session: SessionId, card: SubagentCard) => {
  const turns = useSession(hostKey, session).turns;
  const inspectFolded = useDeveloperModeOn();
  const { subagent } = card;

  return useMemo(
    () => polarisCard({ subagent, items: [], live: NO_LIVE }, turns, inspectFolded),
    [subagent, turns, inspectFolded]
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
