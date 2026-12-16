/** An open handed claim's verdict controls: its delivery, Accept and Send back, the kept choice. */
import { useMemo } from "react";
import { claimChoices, taskKey, useKept } from "../../duo/kept.ts";
import type { HostConnection } from "../../runtime/hostConnection.ts";
import type { SendVerdict } from "../claim.tsx";
import type { TaskRow } from "../model.ts";
import {
  type ClaimIdentity,
  type Delivery,
  hostSteps,
  verdictOutbox,
  type VerdictOutbox,
  type VerdictSteps,
} from "../outbox.ts";
import type { Unsent } from "../unsent.ts";
import { useVerdicts } from "../useVerdicts.ts";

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

/**
 * A row's controls over a constellation's verdicts. A handed row carries its claim's delivery; any
 * other row only an undelivered one on `current`, the Task's latest claim, so a replaced claim's
 * delivery never sits under the new summary.
 */
export const paneVerdictsOf =
  (
    outbox: VerdictOutbox,
    steps: VerdictSteps,
    constellationId: string,
    key: (row: TaskRow) => string,
    choices: ReadonlyMap<string, Unsent>,
    setChoice: (key: string, next: Unsent) => void
  ) =>
  (row: TaskRow, current: ClaimIdentity | null): PaneVerdicts => {
    const slot = key(row);
    const { handed } = row;

    const delivery =
      handed === null
        ? outbox.ofClaim(constellationId, row.id, current)
        : outbox.find(constellationId, row.id, handed);

    const claim = handed ?? delivery?.input ?? null;

    return {
      delivery,
      send: (verdict, reply) => {
        if (claim === null) return;
        void outbox.submit(steps, {
          verdict,
          constellationId,
          taskId: row.id,
          attemptId: claim.attemptId,
          revision: claim.revision,
          head: claim.head,
          reply,
        });
      },
      cancel: () => {
        if (delivery !== null) outbox.cancel(delivery.key);
      },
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
  readonly forRow: (row: TaskRow, current: ClaimIdentity | null) => PaneVerdicts;
  readonly undelivered: ReadonlyArray<StrayVerdict>;
}

/** Verdicts go through the app's outbox to this Host; the unsent choice outlives the pane. */
export const usePaneVerdicts = (
  connection: HostConnection,
  constellationId: string
): TabVerdicts => {
  // Subscribes to the outbox and retries lost deliveries on reconnect.
  useVerdicts(connection, constellationId);
  const [choices, setChoice] = useKept(claimChoices);
  const steps = useMemo(() => hostSteps(connection), [connection]);

  return {
    forRow: paneVerdictsOf(
      verdictOutbox,
      steps,
      constellationId,
      (row) => taskKey(connection.hostId, constellationId, row.id),
      choices,
      setChoice
    ),
    undelivered: strayVerdictsOf(verdictOutbox, steps, constellationId),
  };
};
