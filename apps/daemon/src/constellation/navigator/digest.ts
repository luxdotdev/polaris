import type { ConstellationRecord } from "../../store/constellation.ts";

export const navigatorDigestLine = (record: ConstellationRecord) => {
  const count = record.watch?.pending.size ?? 0;

  return count === 0
    ? []
    : [`Navigator digest: ${count} Lead ${count === 1 ? "Turn" : "Turns"} waiting.`];
};
