/** The header's status line: "3 NEED YOU · 1 FINISHED · 2 CONSTELLATIONS · 2 HOSTS". */
import { FINISHED_WINDOW_MS, type MissionItem } from "../model/types.ts";

export interface StatusPart {
  readonly text: string;
  /** Needs You is the one part in its signal colour. */
  readonly needsYou: boolean;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const finished = (item: MissionItem, now: number) =>
  item.kind === "session" &&
  item.needsYou === null &&
  item.unseenSince !== null &&
  now - Date.parse(item.unseenSince) < FINISHED_WINDOW_MS;

/** Needs You counts sessions and each Lead's nested workers; Working leaves workers out. */
export const statusParts = (
  items: ReadonlyArray<MissionItem>,
  connectedHosts: number,
  now: number
): ReadonlyArray<StatusPart> => {
  let need = 0;
  let done = 0;
  let working = 0;
  let leads = 0;

  for (const item of items) {
    if (item.kind === "lead") {
      leads += 1;
      need += item.needsYou.length;
    } else if (item.kind === "session") {
      if (item.needsYou !== null) need += 1;
      else if (item.state === "working") working += 1;

      if (finished(item, now)) done += 1;
    }
  }

  const parts: Array<StatusPart> = [];

  if (need > 0) parts.push({ text: count(need, "needs you", "need you"), needsYou: true });

  if (done > 0) parts.push({ text: `${done} finished`, needsYou: false });

  if (working > 0) parts.push({ text: `${working} working`, needsYou: false });

  if (leads > 0) {
    parts.push({ text: count(leads, "constellation", "constellations"), needsYou: false });
  }

  parts.push({ text: count(connectedHosts, "host", "hosts"), needsYou: false });

  return parts;
};
