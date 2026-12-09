import { Inspection, type Attempt, type AttemptId } from "@polaris/protocol";
import type { ConstellationRecord } from "./constellation.ts";

/** The Attempt's Inspection with its outcome, when the event names the one it carries. */
export const inspectionPatch = (
  record: ConstellationRecord,
  event: { readonly attemptId: AttemptId; readonly inspectionId: string },
  outcome: Pick<Inspection, "state" | "reason" | "endedAt"> & { mergeRefusal?: string | null }
): Partial<typeof Attempt.Type> => {
  const current = record.graph.attempts.find((a) => a.id === event.attemptId)?.inspection;

  return current == null || current.id !== event.inspectionId
    ? {}
    : {
        inspection: new Inspection({
          id: current.id,
          sessionId: current.sessionId,
          head: current.head,
          accept: current.accept,
          startedAt: current.startedAt,
          mergeRefusal: current.mergeRefusal,
          ...outcome,
        }),
      };
};
