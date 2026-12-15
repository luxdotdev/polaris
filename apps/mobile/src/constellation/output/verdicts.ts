/** An open handed claim's verdict controls: its delivery, Accept and Send back, the kept choice. */
import { claimChoices, taskKey, useKept } from "../../duo/kept.ts";
import type { HostConnection } from "../../runtime/hostConnection.ts";
import type { SendVerdict } from "../claim.tsx";
import type { TaskRow } from "../model.ts";
import type { Delivery } from "../outbox.ts";
import type { Unsent } from "../unsent.ts";
import { useVerdicts, type Verdicts } from "../useVerdicts.ts";

export interface PaneVerdicts {
  readonly delivery: Delivery | null;
  readonly send: SendVerdict;
  readonly cancel: () => void;
  readonly unsent: Unsent | null;
  readonly onUnsent: (next: Unsent) => void;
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

/** Verdicts go through the app's outbox to this Host; the unsent choice outlives the pane. */
export const usePaneVerdicts = (
  connection: HostConnection,
  constellationId: string
): ((row: TaskRow) => PaneVerdicts) => {
  const verdicts = useVerdicts(connection, constellationId);
  const [choices, setChoice] = useKept(claimChoices);

  return paneVerdictsOf(
    verdicts,
    (row) => taskKey(connection.hostId, constellationId, row.id),
    choices,
    setChoice
  );
};
