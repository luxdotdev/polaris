/** The header's status line: "3 NEED YOU · 1 FINISHED · 2 CONSTELLATIONS · 2 HOSTS". */
import { isWorking } from "../model/sections.ts";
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

const tally = (items: ReadonlyArray<MissionItem>, now: number) => {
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
      else if (isWorking(item)) working += 1;

      if (finished(item, now)) done += 1;
    }
  }

  return { need, done, working, leads };
};

/** Needs You counts sessions and each Lead's nested workers; Working leaves workers out. */
export const statusParts = (
  items: ReadonlyArray<MissionItem>,
  connectedHosts: number,
  now: number
): ReadonlyArray<StatusPart> => {
  const { need, done, working, leads } = tally(items, now);

  const parts: ReadonlyArray<StatusPart | null> = [
    need > 0 ? { text: count(need, "needs you", "need you"), needsYou: true } : null,
    done > 0 ? { text: `${done} finished`, needsYou: false } : null,
    working > 0 ? { text: `${working} working`, needsYou: false } : null,
    leads > 0 ? { text: count(leads, "constellation", "constellations"), needsYou: false } : null,
    connectedHosts > 0 ? { text: count(connectedHosts, "host", "hosts"), needsYou: false } : null,
  ];

  // Each part is hidden at zero (DESIGN.md, Mission Control).
  return parts.filter((part) => part !== null);
};
