/**
 * A Constellation card's actions (07-6): Send, Approve, Retry, Start, Compact, Restart fresh and
 * Hand over go through one action store keyed by the item, so a card has one in flight at a time.
 */
import { createActionStore } from "@polaris/view-state";
import { Option } from "effect";
import { useEffect, useSyncExternalStore } from "react";

/** One action in flight per card; a press while one is pending sends nothing. */
export const cardActions = createActionStore<true, null>({ defect: () => null });

/** Runs `task` for the card unless one is in flight; true when this press's task landed. */
export const runCardAction = async (key: string, task: () => Promise<boolean>) => {
  const outcome = await cardActions.run(key, async () =>
    (await task())
      ? { ok: true as const, value: true as const }
      : { ok: false as const, error: null }
  );

  return Option.exists(outcome, (o) => o.ok);
};

/** Whether the card's action is in flight; its settled record goes with the card. */
export const useCardBusy = (key: string): boolean => {
  useEffect(() => () => cardActions.forgetSettled((k) => k === key), [key]);

  return (
    useSyncExternalStore(cardActions.subscribe, () => cardActions.get(key)).value === "pending"
  );
};
