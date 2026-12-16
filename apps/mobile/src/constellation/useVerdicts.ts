/** The screen's view of the verdict outbox: each row's delivery, sending, and retry on reconnect. */
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { useLiveHost } from "../runtime/hosts.tsx";
import type { SendVerdict } from "./claim.tsx";
import { claimIdentityOf } from "./output/model.ts";
import type { ConstellationSource, TaskRow } from "./model.ts";
import {
  type Delivery,
  deliveryKey,
  hostSteps,
  verdictOutbox,
  type VerdictOutbox,
  type VerdictSteps,
} from "./outbox.ts";

export interface Verdicts {
  /** Given the attempt a surface shows, its delivered verdict stays after the claim moves on. */
  readonly find: (row: TaskRow, attemptId?: string) => Delivery | null;
  readonly send: (row: TaskRow) => SendVerdict;
  readonly cancel: (row: TaskRow) => void;
}

/** A constellation's verdicts through an outbox to a Host's steps; the hook passes the app's. */
export const verdictsOf = (
  outbox: VerdictOutbox,
  steps: VerdictSteps,
  constellationId: string,
  source: ConstellationSource
): Verdicts => {
  const find = (row: TaskRow, attemptId?: string) => {
    if (row.handed !== null) return outbox.find(constellationId, row.id, row.handed);
    const current = claimIdentityOf(source, row.id);

    return outbox.ofClaim(constellationId, row.id, current, attemptId);
  };

  return {
    find,
    send: (row) => (verdict, reply) => {
      const { id, handed } = row;
      // Once the claim leaves the user, its delivery holds the claim it was for.
      const claim = handed ?? find(row)?.input;

      if (claim === undefined) return;
      void outbox.submit(steps, {
        verdict,
        constellationId,
        taskId: id,
        attemptId: claim.attemptId,
        revision: claim.revision,
        head: claim.head,
        reply,
      });
    },
    cancel: (row) => {
      const d = find(row);

      if (d !== null) outbox.cancel(deliveryKey(d.input));
    },
  };
};

export const useVerdictSteps = (connection: HostConnection, constellationId: string) => {
  // Re-renders the screen as deliveries move; rows read them through find.
  useSyncExternalStore(verdictOutbox.subscribe, verdictOutbox.version);
  const live = useLiveHost(connection);
  const steps = useMemo(() => hostSteps(connection), [connection]);

  useEffect(() => {
    if (live !== null) verdictOutbox.retryLost(steps, constellationId);
  }, [live, steps, constellationId]);

  return steps;
};

export const useVerdicts = (
  connection: HostConnection,
  constellationId: string,
  source: ConstellationSource
): Verdicts => {
  const steps = useVerdictSteps(connection, constellationId);

  return useMemo(
    () => verdictsOf(verdictOutbox, steps, constellationId, source),
    [constellationId, steps, source]
  );
};
