/**
 * The live fan-out: one bounded buffer per subscriber, so a stalled Client
 * costs at most `capacity` items. Publishing never blocks a commit. On
 * overflow the subscriber is dropped rather than skipping an event, so its
 * stream has no gaps: it ends, and the Client resumes from its last sequence
 * (replayed from the `events` table). Ephemeral items (Deltas, item progress)
 * are only buffered while the buffer is less than half full; a Client that
 * falls behind loses some live output but still gets every item's final state.
 */
import type {
  AsideEntryId,
  AsideId,
  EventEnvelope,
  SessionId,
  SubagentId,
  TurnId,
  TurnItem,
} from "@polaris/protocol";
import { type Cause, Data, Effect, Predicate, Queue, Stream } from "effect";
import { type ReadModel, sessionOf } from "./model.ts";
import { startupSessions } from "./startupSessions.ts";

/** What subscribers receive: committed events, and ephemeral output deltas and item progress. */
export type LiveItem =
  | {
      readonly _tag: "Event";
      readonly envelope: EventEnvelope;
      readonly sessionId: SessionId | null;
      /** The persisted spawn link's parent, not the event's owning session. */
      readonly polarisParent?: SessionId;
    }
  | {
      readonly _tag: "Delta";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      readonly itemId: string;
      readonly field: "text" | "output";
      readonly text: string;
      /** Set for a Subagent's own item. */
      readonly subagentId: SubagentId | null;
    }
  | {
      readonly _tag: "ItemProgress";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      readonly item: TurnItem;
      readonly subagentId: SubagentId | null;
    }
  | {
      /** Text an Aside's runner just wrote (ADR 0125); never a Subagent's. */
      readonly _tag: "AsideDelta";
      readonly sessionId: SessionId;
      readonly asideId: AsideId;
      readonly entryId: AsideEntryId;
      readonly text: string;
      /** Characters of the answer written before `text` (`applyAsideDelta`). */
      readonly offset: number;
    };

/** Constructors and matchers for `LiveItem`. */
export const LiveItem = Data.taggedEnum<LiveItem>();

export type EphemeralItem = Extract<LiveItem, { _tag: "Delta" | "ItemProgress" | "AsideDelta" }>;

export interface SubscribeOptions {
  /** Only this session's items; cheaper than a filter, since other sessions' items skip it. */
  readonly sessionId?: SessionId | undefined;
  readonly filter?: ((item: LiveItem) => boolean) | undefined;
  readonly includeConstellation?: boolean;
  readonly includePolarisSubagents?: boolean;
}

/** Characters of one item's live text kept for an Aside: the newest, older text is dropped. */
export const LIVE_TEXT_LIMIT = 8_000;

/** A session's Turn in flight as its live output shows it, before any of it is committed. */
export interface InFlight {
  readonly turnId: TurnId;
  /** Each unfinished message's text so far (its newest `LIVE_TEXT_LIMIT` characters), by item id. */
  readonly texts: ReadonlyMap<string, string>;
  /** Each unfinished item as last reported: a running command, Tool Call or plan. */
  readonly items: ReadonlyMap<string, TurnItem>;
}

interface Flight {
  turnId: TurnId;
  readonly texts: Map<string, string>;
  readonly items: Map<string, TurnItem>;
}

/**
 * What each session's Turn in flight has written and not committed yet, for an Aside asked
 * mid-message (ADR 0125). Fed by what the hub publishes anyway: no timer, and nothing kept
 * once the item completes or the Turn ends.
 */
class InFlightOutput {
  readonly #bySession = new Map<SessionId, Flight>();

  get(sessionId: SessionId): InFlight | null {
    return this.#bySession.get(sessionId) ?? null;
  }

  #flight(sessionId: SessionId, turnId: TurnId): Flight {
    const known = this.#bySession.get(sessionId);

    if (known?.turnId === turnId) return known;
    const fresh: Flight = { turnId, texts: new Map(), items: new Map() };

    this.#bySession.set(sessionId, fresh);

    return fresh;
  }

  note(item: LiveItem): void {
    if (Predicate.isTagged(item, "Delta")) {
      if (item.field !== "text" || item.subagentId !== null) return;
      const { texts } = this.#flight(item.sessionId, item.turnId);
      const text = (texts.get(item.itemId) ?? "") + item.text;

      // Trimmed only once it is twice the limit, so a long message isn't re-sliced per Delta.
      texts.set(
        item.itemId,
        text.length > LIVE_TEXT_LIMIT * 2 ? text.slice(-LIVE_TEXT_LIMIT) : text
      );
    } else if (Predicate.isTagged(item, "ItemProgress")) {
      if (item.subagentId === null)
        this.#flight(item.sessionId, item.turnId).items.set(item.item.id, item.item);
    } else if (Predicate.isTagged(item, "Event")) this.#settle(item.envelope.event);
  }

  /** A completed item's live text goes; a Turn starting or ending drops the session's. */
  #settle(event: EventEnvelope["event"]): void {
    if (Predicate.isTagged(event, "TurnItemCompleted")) {
      const flight = this.#bySession.get(event.sessionId);

      flight?.texts.delete(event.item.id);
      flight?.items.delete(event.item.id);
    } else if (Predicate.isTagged(event, "TurnEnded") || Predicate.isTagged(event, "TurnStarted"))
      this.#bySession.delete(event.turn.sessionId);
  }
}

interface Subscriber {
  readonly includeConstellation: boolean;
  readonly includePolarisSubagents: boolean;
  readonly queue: Queue.Queue<LiveItem, Cause.Done>;
  readonly filter: ((item: LiveItem) => boolean) | undefined;
  /** Set for a subscriber to one session only. */
  readonly sessionId: SessionId | undefined;
}

type RelatedRoute = "includePolarisSubagents" | "includeConstellation";

const NO_RELATED_SESSIONS: ReadonlyArray<SessionId> = [];

export class LiveHub {
  // Subscribers to one session are kept apart, so an item (most are one session's
  // Deltas) visits only that session's subscribers, not every stream of every Client.
  readonly #everything = new Set<Subscriber>();
  readonly #bySession = new Map<SessionId, Set<Subscriber>>();
  readonly #capacity: number;
  readonly #ephemeralLimit: number;
  readonly #inFlight = new InFlightOutput();
  #size = 0;

  constructor(capacity: number) {
    this.#capacity = capacity;
    this.#ephemeralLimit = Math.max(1, Math.floor(capacity / 2));
  }

  /** Live subscribers right now. */
  get size(): number {
    return this.#size;
  }

  /** The session's uncommitted live output, or null when its Turn has written none. */
  inFlight(sessionId: SessionId): InFlight | null {
    return this.#inFlight.get(sessionId);
  }

  publish(item: LiveItem, relatedSessions: ReadonlyArray<SessionId> = NO_RELATED_SESSIONS): void {
    if (!Predicate.isTagged(item, "AsideDelta")) this.#inFlight.note(item);

    if (this.#everything.size > 0) this.#offer(this.#everything, item);

    if (item.sessionId !== null) {
      const bucket = this.#bySession.get(item.sessionId);

      if (bucket !== undefined) this.#offer(bucket, item);
    }

    if (Predicate.isTagged(item, "Event") && item.polarisParent !== undefined)
      this.#offerRelated(item, item.polarisParent, "includePolarisSubagents");

    if (relatedSessions.length === 0) return;

    for (const sessionId of new Set(relatedSessions))
      this.#offerRelated(item, sessionId, "includeConstellation");
  }

  #offerRelated(item: LiveItem, sessionId: SessionId, route: RelatedRoute) {
    if (sessionId === item.sessionId) return;
    const bucket = this.#bySession.get(sessionId);

    if (bucket !== undefined) this.#offer(bucket, item, route);
  }

  /** A stream of what is published from now on, for as long as the scope lives. */
  subscribe(options?: SubscribeOptions) {
    return Effect.gen({ self: this }, function* () {
      const queue = yield* Queue.dropping<LiveItem, Cause.Done>(this.#capacity);
      const sessionId = options?.sessionId;

      const subscriber: Subscriber = {
        queue,
        filter: options?.filter,
        sessionId,
        includeConstellation: options?.includeConstellation === true,
        includePolarisSubagents: options?.includePolarisSubagents === true,
      };

      if (sessionId === undefined) {
        this.#everything.add(subscriber);
      } else {
        const bucket = this.#bySession.get(sessionId) ?? new Set<Subscriber>();
        bucket.add(subscriber);
        this.#bySession.set(sessionId, bucket);
      }

      this.#size++;
      yield* Effect.addFinalizer(() => Effect.sync(() => this.#drop(subscriber)));

      return Stream.fromQueue(queue);
    });
  }

  #drop(subscriber: Subscriber): void {
    const bucket =
      subscriber.sessionId === undefined
        ? this.#everything
        : this.#bySession.get(subscriber.sessionId);

    if (bucket === undefined || !bucket.delete(subscriber)) return;
    this.#size--;

    if (bucket.size === 0 && subscriber.sessionId !== undefined) {
      this.#bySession.delete(subscriber.sessionId);
    }

    Queue.endUnsafe(subscriber.queue);
  }

  #offer(subscribers: ReadonlySet<Subscriber>, item: LiveItem, related?: RelatedRoute): void {
    for (const subscriber of subscribers) {
      if (related !== undefined && !subscriber[related]) continue;

      if (subscriber.filter !== undefined && !subscriber.filter(item)) continue;

      if (!Predicate.isTagged(item, "Event")) {
        if (Queue.sizeUnsafe(subscriber.queue) < this.#ephemeralLimit)
          Queue.offerUnsafe(subscriber.queue, item);
        continue;
      }

      if (!Queue.offerUnsafe(subscriber.queue, item)) this.#drop(subscriber);
    }
  }
}

/** Publishes a committed event to its session's, spawning parent's and startup waiters' streams. */
export const publishCommitted = (hub: LiveHub, envelope: EventEnvelope, model: ReadModel) => {
  const event = envelope.event;
  const sessionId = sessionOf(event);

  const polarisParent = Predicate.isTagged(event, "SessionCreated")
    ? event.session.subagent?.parentSessionId
    : sessionId === null
      ? undefined
      : model.sessions.get(sessionId)?.session.subagent?.parentSessionId;

  hub.publish(
    LiveItem.Event(
      polarisParent === undefined ? { envelope, sessionId } : { envelope, sessionId, polarisParent }
    ),
    startupSessions(event, model)
  );
};
