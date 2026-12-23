/** Where a dragged or stepped item lands in the top bar and its All list. Pure, so unit-tested. */

export interface Placement<A> {
  /** Every item in order, ones not on screen included. */
  readonly order: ReadonlyArray<A>;
  /** The items on screen, in order, before the move. */
  readonly visible: ReadonlyArray<A>;
  readonly moved: A;
  /** Its index among the visible ones once moved. */
  readonly to: number;
}

/**
 * What `moved` goes right before; null for the end, undefined when it stays. It lands beside the
 * visible item it passed, so ones off screen between two chips keep to their other neighbour.
 */
export const placeBefore = <A>({
  order,
  visible,
  moved,
  to,
}: Placement<A>): A | null | undefined => {
  const from = visible.indexOf(moved);
  const others = visible.filter((item) => item !== moved);
  const rest = order.filter((item) => item !== moved);

  if (from === -1 || to === from || rest.length === order.length) return undefined;
  const passed = to < from ? others[to] : others[to - 1];
  const at = passed === undefined ? -1 : rest.indexOf(passed);

  if (at === -1) return undefined;

  return to < from ? passed : (rest[at + 1] ?? null);
};

/** `list` with `moved` right before `before`, or last when null. */
export const withMoved = <A>(
  list: ReadonlyArray<A>,
  moved: A,
  before: A | null
): ReadonlyArray<A> => {
  const rest = list.filter((item) => item !== moved);
  const at = before === null ? -1 : rest.indexOf(before);

  return rest.toSpliced(at === -1 ? rest.length : at, 0, moved);
};

/** An item's box along the bar (x) or the list (y), in the scroller's content. */
export interface Extent {
  readonly start: number;
  readonly end: number;
}

const centre = ({ start, end }: Extent) => (start + end) / 2;

/** `home` moved `by`, kept inside its group: past the ends it would stretch what scrolls. */
export const dragged = (others: ReadonlyArray<Extent>, home: Extent, by: number): Extent => {
  const start = Math.min(home.start, ...others.map((o) => o.start));
  const end = Math.max(home.end, ...others.map((o) => o.end));
  const kept = Math.min(Math.max(by, start - home.start), end - home.end);

  return { start: home.start + kept, end: home.end + kept };
};

/**
 * The index the item from `home` drops at among `others`, held at `at`: past each one whose
 * middle its leading edge crossed, so a wide item reaches the ends as a narrow one does.
 */
export const dropIndex = (others: ReadonlyArray<Extent>, home: Extent, at: Extent): number =>
  others.filter((other) => (other.start >= home.start ? at.end : at.start) > centre(other)).length;

/** Where the insertion line shows for a drop at `to`: midway between the two neighbours. */
export const dropLine = (others: ReadonlyArray<Extent>, to: number): number => {
  const before = others[to - 1];
  const after = others[to];

  if (before === undefined) return (after?.start ?? 0) - 2;

  return after === undefined ? before.end + 2 : (before.end + after.start) / 2;
};
