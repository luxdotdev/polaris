/** An open handed claim's verdict controls: its delivery, Accept and Send back, the kept choice. */
import { useMemo } from "react";
import { claimChoices, taskKey, useKept } from "../../duo/kept.ts";
import type { HostConnection } from "../../runtime/hostConnection.ts";
import type { SendVerdict } from "../claim.tsx";
import type { TaskRow } from "../model.ts";
import {
  type Delivery,
  hostSteps,
  verdictOutbox,
  type VerdictOutbox,
  type VerdictSteps,
} from "../outbox.ts";
import type { Unsent } from "../unsent.ts";
import { useVerdicts, type Verdicts } from "../useVerdicts.ts";

export interface PaneVerdicts {
  readonly delivery: Delivery | null;
  readonly send: SendVerdict;
  readonly cancel: () => void;
  readonly unsent: Unsent | null;
  readonly onUnsent: (next: Unsent) => void;
}

/** One undelivered verdict, bound to the claim it was for rather than to whatever row is there now. */
export interface StrayVerdict {
  readonly delivery: Delivery;
  readonly send: SendVerdict;
  readonly cancel: () => void;
}

/** An open row's controls over a constellation's verdicts and the kept unsent choices. */
export const paneVerdictsOf =
  (
    verdicts: Verdicts,
    key: (row: TaskRow) => string,
    choices: ReadonlyMap<string, Unsent>,
    setChoice: (key: string, next: Unsent) => void
  ) =>
  (row: TaskRow): PaneVerdicts => {
    const slot = key(row);

    return {
      delivery: verdicts.find(row),
      send: verdicts.send(row),
      cancel: () => verdicts.cancel(row),
      unsent: choices.get(slot) ?? null,
      onUnsent: (next) => setChoice(slot, next),
    };
  };

/** Every undelivered verdict of a constellation; Retry and Edit resend that exact claim's. */
export const strayVerdictsOf = (
  outbox: VerdictOutbox,
  steps: VerdictSteps,
  constellationId: string
): ReadonlyArray<StrayVerdict> =>
  outbox.undelivered(constellationId).map((delivery) => ({
    delivery,
    send: (verdict, reply) => void outbox.submit(steps, { ...delivery.input, verdict, reply }),
    cancel: () => outbox.cancel(delivery.key),
  }));

/** The tab's verdicts: each row's, and every undelivered one, wherever its row went. */
export interface TabVerdicts {
  readonly forRow: (row: TaskRow) => PaneVerdicts;
  readonly undelivered: ReadonlyArray<StrayVerdict>;
}

/** Verdicts go through the app's outbox to this Host; the unsent choice outlives the pane. */
export const usePaneVerdicts = (
  connection: HostConnection,
  constellationId: string
): TabVerdicts => {
  // Subscribes to the outbox, so `undelivered` is read again as deliveries move.
  const verdicts = useVerdicts(connection, constellationId);
  const [choices, setChoice] = useKept(claimChoices);
  const steps = useMemo(() => hostSteps(connection), [connection]);

  return {
    forRow: paneVerdictsOf(
      verdicts,
      (row) => taskKey(connection.hostId, constellationId, row.id),
      choices,
      setChoice
    ),
    undelivered: strayVerdictsOf(verdictOutbox, steps, constellationId),
  };
};
