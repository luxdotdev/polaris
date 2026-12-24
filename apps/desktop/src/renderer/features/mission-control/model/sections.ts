/**
 * The empty query's fixed sections and the stable-rows merge (ADR 0141). Each row shows in the
 * first section that takes it, so ids stay unique across the list.
 */
import {
  FINISHED_WINDOW_MS,
  type MissionItem,
  SECTION_CAPS,
  SECTION_IDS,
  type Section,
  type SectionId,
  type SessionItem,
} from "./types.ts";

/** Everything the sections are built from, already turned into rows. */
export interface SectionInput {
  readonly items: ReadonlyArray<MissionItem>;
  /** Place and session ids opened lately on this device, newest first. */
  readonly recent: ReadonlyArray<string>;
  /** Item id → frecency score from `frecency.ts`. */
  readonly frecency: ReadonlyMap<string, number>;
  /** Epoch ms, for Finished's 12-hour window. */
  readonly now: number;
  /** Constellation workers' session ids (`lead.ts`): never their own rows, nor counted. */
  readonly workers: ReadonlySet<string>;
}

const time = (iso: string | null) => (iso === null ? Number.NaN : Date.parse(iso));

const newestFirst =
  (pick: (item: SessionItem) => string | null) => (a: SessionItem, b: SessionItem) =>
    (time(pick(b)) || 0) - (time(pick(a)) || 0);

export const isNeedsYou = (item: MissionItem): boolean => {
  if (item.kind === "lead") return item.needsYou.length > 0;

  return item.kind === "session" && (item.needsYou !== null || item.state === "needs-you");
};

/** Unseen, and its Turn ended less than 12 hours ago. */
export const isFinished = (item: SessionItem, now: number): boolean => {
  const since = time(item.unseenSince);

  return !Number.isNaN(since) && now - since < FINISHED_WINDOW_MS;
};

export const isWorking = (item: SessionItem): boolean =>
  item.state === "working" || item.state === "starting";

const sessions = (items: ReadonlyArray<MissionItem>) =>
  items.filter((i): i is SessionItem => i.kind === "session");

/** Each section's candidates in order, before dedupe and caps. */
const candidates = (input: SectionInput, rows: ReadonlyArray<MissionItem>) => {
  const byId = new Map(rows.map((i) => [i.id, i]));

  return {
    needsYou: [
      ...rows.filter((i) => i.kind === "lead" && isNeedsYou(i)),
      ...sessions(rows)
        .filter(isNeedsYou)
        .toSorted(newestFirst((i) => i.updatedAt)),
    ],
    finished: sessions(rows)
      .filter((i) => isFinished(i, input.now))
      .toSorted(newestFirst((i) => i.unseenSince)),
    recent: input.recent.flatMap((id) => byId.get(id) ?? []),
    frequent: rows
      .filter((i) => (input.frecency.get(i.id) ?? 0) > 0)
      .toSorted((a, b) => (input.frecency.get(b.id) ?? 0) - (input.frecency.get(a.id) ?? 0)),
    working: sessions(rows)
      .filter(isWorking)
      .toSorted(newestFirst((i) => i.updatedAt)),
  } satisfies Record<SectionId, ReadonlyArray<MissionItem>>;
};

/** A Constellation worker's session: never its own row (ENG-586). */
export const isWorkerSession = (item: MissionItem, workers: ReadonlySet<string>): boolean =>
  item.kind === "session" && workers.has(item.sessionId);

const isRow = (workers: ReadonlySet<string>) => (item: MissionItem) =>
  (item.kind === "session" ||
    item.kind === "lead" ||
    item.kind === "place" ||
    item.kind === "review") &&
  !isWorkerSession(item, workers);

/** Needs you · Finished · Recent · Frequent · Working, capped, empty ones left out. */
export const buildSections = (input: SectionInput): ReadonlyArray<Section> => {
  const rows = input.items.filter(isRow(input.workers));
  const lists = candidates(input, rows);
  const taken = new Set<string>();

  return SECTION_IDS.flatMap((id): Array<Section> => {
    const fresh = lists[id].filter((item, at, all) => {
      const first = all.findIndex((other) => other.id === item.id) === at;

      return first && !taken.has(item.id);
    });

    const cap = SECTION_CAPS[id];
    const shown = fresh.slice(0, cap);

    // Only shown rows are taken, so a row clipped here can still show in a later section.
    for (const item of shown) taken.add(item.id);

    return shown.length === 0
      ? []
      : [{ id, items: shown, overflow: Math.max(0, fresh.length - cap) }];
  });
};

/**
 * Merges late results into what is shown: the focused row and every row still present keep
 * their place; only rows that left are replaced. The focused row stays even if it left, so the
 * row under the user's Enter never vanishes. Rows still present carry `next`'s copy.
 */
export const stableMerge = (
  shown: ReadonlyArray<MissionItem>,
  next: ReadonlyArray<MissionItem>,
  focusedId: string | null
): ReadonlyArray<MissionItem> => {
  const nextById = new Map(next.map((i) => [i.id, i]));

  const slots = shown.map((item) => nextById.get(item.id) ?? (item.id === focusedId ? item : null));

  const kept = new Set(slots.flatMap((s) => (s === null ? [] : [s.id])));
  const arrivals = next.filter((i) => !kept.has(i.id));
  let a = 0;

  const filled = slots.flatMap((slot) => {
    if (slot !== null) return [slot];
    const arrival = arrivals[a];

    if (arrival === undefined) return [];
    a += 1;

    return [arrival];
  });

  return [...filled, ...arrivals.slice(a)];
};

/** `stableMerge` section by section; a focused row that moved section stays where it was. */
export const stableMergeSections = (
  shown: ReadonlyArray<Section>,
  next: ReadonlyArray<Section>,
  focusedId: string | null
): ReadonlyArray<Section> => {
  const home = shown.find((s) => s.items.some((i) => i.id === focusedId))?.id ?? null;
  const nextById = new Map(next.flatMap((s) => s.items.map((i) => [i.id, i] as const)));

  return SECTION_IDS.flatMap((id): Array<Section> => {
    const before = shown.find((s) => s.id === id)?.items ?? [];
    const after = next.find((s) => s.id === id);
    const keep = home === id ? focusedId : null;

    const incoming = (after?.items ?? []).filter(
      (i) => home === null || i.id !== focusedId || keep !== null
    );

    // A focused row kept after moving section carries its copy from the section it moved to.
    const merged = stableMerge(before, incoming, keep).map((i) =>
      i.id === keep ? (nextById.get(i.id) ?? i) : i
    );

    const items = merged.slice(0, Math.max(SECTION_CAPS[id], incoming.length));
    const overflow = (after?.overflow ?? 0) + merged.length - items.length;

    return items.length === 0 ? [] : [{ id, items, overflow }];
  });
};
