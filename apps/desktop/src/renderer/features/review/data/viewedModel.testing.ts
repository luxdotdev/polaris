/**
 * A reference model of one pull request file's pending Viewed mark (`viewedStore.ts`) for the
 * Tear tests. Actions in one concurrent round may take effect in any order, so the model keeps
 * every world an allowed order could reach, and the tests check the app is in one of them.
 */
import { assert, expect } from "@anomaly/tear/mbt";

export interface MarkWorld {
  /** The mark shown until GitHub agrees: the latest click, or null once settled or undone. */
  readonly pending: boolean | null;
  /** The revision of the newest detail stored; an older one is dropped and settles nothing. */
  readonly storedRev: number;
  /** The latest click's id; only its refusal undoes the mark. */
  readonly latest: number;
  /** Clicks GitHub hasn't answered; a detail settles nothing while one is open. */
  readonly inFlight: ReadonlyArray<number>;
  /** The fetch revision main had stamped when GitHub took the mark; only a later fetch settles it. */
  readonly ackedRev: number | null;
}

export type MarkEvent =
  | { readonly kind: "click"; readonly id: number; readonly viewed: boolean }
  | { readonly kind: "markDone"; readonly id: number; readonly ok: boolean; readonly stamp: number }
  | {
      readonly kind: "detail";
      readonly rev: number;
      readonly viewed: boolean;
      /** Through the detail store, which drops a detail older than the one it holds. */
      readonly ordered: boolean;
    }
  | { readonly kind: "none" };

export const initialMarkWorld: MarkWorld = {
  pending: null,
  storedRev: 0,
  latest: 0,
  inFlight: [],
  ackedRev: null,
};

const cleared = (world: MarkWorld): MarkWorld => ({ ...world, pending: null, ackedRev: null });

const applyEvent = (world: MarkWorld, event: MarkEvent): MarkWorld => {
  switch (event.kind) {
    case "click":
      return {
        ...world,
        pending: event.viewed,
        latest: event.id,
        inFlight: [...world.inFlight, event.id],
      };
    case "markDone": {
      const inFlight = world.inFlight.filter((id) => id !== event.id);

      if (event.ok)
        return { ...world, inFlight, ackedRev: Math.max(world.ackedRev ?? 0, event.stamp) };

      return event.id === world.latest ? cleared({ ...world, inFlight }) : { ...world, inFlight };
    }

    case "detail": {
      if (event.ordered && event.rev < world.storedRev) return world;
      const stored = event.ordered ? { ...world, storedRev: event.rev } : world;

      const settles =
        world.inFlight.length === 0 &&
        world.pending === event.viewed &&
        event.rev > (world.ackedRev ?? Number.NEGATIVE_INFINITY);

      return settles ? cleared(stored) : stored;
    }

    case "none":
      return world;
  }
};

const orders = (events: ReadonlyArray<MarkEvent>): MarkEvent[][] => {
  if (events.length <= 1) return [[...events]];

  return events.flatMap((first, index) =>
    orders([...events.slice(0, index), ...events.slice(index + 1)]).map((rest) => [first, ...rest])
  );
};

const clickIds = (order: ReadonlyArray<MarkEvent>) =>
  order.flatMap((event) => (event.kind === "click" ? [event.id] : []));

/** Clicks run synchronously in id order, so only orders keeping that are possible. */
const possible = (order: ReadonlyArray<MarkEvent>) =>
  clickIds(order).every((id, index, ids) => index === 0 || ids[index - 1]! < id);

const keyOf = (world: MarkWorld) =>
  JSON.stringify({ ...world, inFlight: [...world.inFlight].sort((a, b) => a - b) });

/** Every world reachable from `worlds` by one round's events, taken in any possible order. */
export const advanceRound = (
  worlds: ReadonlyArray<MarkWorld>,
  events: ReadonlyArray<MarkEvent>
): MarkWorld[] => {
  const next = new Map<string, MarkWorld>();

  for (const world of worlds) {
    for (const order of orders(events).filter(possible)) {
      const reached = order.reduce(applyEvent, world);

      next.set(keyOf(reached), reached);
    }
  }

  return [...next.values()];
};

/** Checks the app's pending mark is one a possible order reaches, naming the broken rule. */
export const checkPending = (actual: boolean | null, allowed: ReadonlyArray<boolean | null>) => {
  if (allowed.length !== 1) {
    assert(
      allowed.includes(actual),
      "pending-mark-is-a-reachable-one",
      `${String(actual)} not in ${JSON.stringify(allowed)}`
    );

    return;
  }

  const name =
    allowed[0] === null ? "settled-or-refused-mark-is-cleared" : "unsettled-mark-is-kept";

  expect(actual, name).toEqual(allowed[0] ?? null);
};

/** The round buffer the tests keep in their JSON state. */
export interface RoundState {
  worlds: MarkWorld[];
  buffer: MarkEvent[];
  sent: number;
}

export const initialRound = (): RoundState => ({
  worlds: [initialMarkWorld],
  buffer: [],
  sent: 0,
});

/** Records one send of the current round. */
export const noteSent = (round: RoundState) => {
  round.sent += 1;
};

/** Records one reply; once every send of the round has replied, folds the round in. */
export const noteReply = (round: RoundState, event: MarkEvent) => {
  round.buffer.push(event);

  if (round.buffer.length < round.sent) return;
  round.worlds = advanceRound(round.worlds, round.buffer);
  round.buffer = [];
  round.sent = 0;
};

export const pendingValues = (round: Readonly<{ worlds: ReadonlyArray<MarkWorld> }>) => [
  ...new Set(round.worlds.map((world) => world.pending)),
];
