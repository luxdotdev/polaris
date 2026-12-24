/**
 * A scripted Host for `follow`: one constellation stream per subscribe, and status and lead reads
 * that answer only when the test says, so replies can come late, out of order or after cleanup.
 */
import type { DaemonClient } from "@polaris/client/rpc";
import {
  ConstellationFinding,
  ConstellationRejected,
  ConstellationResult,
  ConstellationStreamItem,
  Sequence,
  type SessionStreamItem,
} from "@polaris/protocol";
import { Effect, Queue, Stream } from "effect";
import { snapshot } from "../thread/daemon.testing.ts";
import { lastFollowed, type Followed } from "./feed.ts";
import { follow, type Schedule, watchStore } from "./follow.ts";
import type { ConstellationSource } from "./model.ts";
import { constellation, projection, task } from "./stats/fixtures.testing.ts";

const REJECT = Symbol("reject");

interface Pending<A> {
  readonly answer: PromiseWithResolvers<A>;
  answered: boolean;
  /** The constellation it was asked for. */
  readonly for: string;
}

export interface FakeHost {
  readonly client: DaemonClient;
  /** Every `constellation.status` read, in the order asked. */
  readonly statusReads: Array<Pending<ConstellationSource | null>>;
  /** Every lead read (`subscribeSession`), in the order asked. */
  readonly leadReads: Array<Pending<SessionStreamItem>>;
  /** Sends a Snapshot on the newest stream; `follow` re-reads the status after it. */
  readonly snapshot: (source: ConstellationSource) => void;
  readonly reject: (message: string) => void;
  /** `follow`'s timers: each waits for `fire`. */
  readonly later: Schedule;
  /** `follow`'s time limits on status reads: each waits for `expire`. */
  readonly deadline: Schedule;
  /** Each status read's time limit, in the order asked. */
  readonly limits: Array<number>;
  /** Runs out the time of every status read in flight. */
  readonly expire: () => void;
  /** Runs every timer now waiting: a burst's re-read, or a retry. */
  readonly fire: () => void;
}

/** A constellation named for what it is, so a test can tell which one a view shows. */
export const sourceNamed = (name: string): ConstellationSource => ({
  constellation: constellation([task("A1")], [], "running", name),
  projections: [projection("A1", "working")],
});

export const leadSnapshot = (model: string) => snapshot([], { model });

const pending = <A>(id: string): Pending<A> => ({
  answer: Promise.withResolvers<A>(),
  answered: false,
  for: id,
});

export const answer = <A>(read: Pending<A> | undefined, value: A) => {
  if (read === undefined) throw new Error("that read was never asked");

  if (read.answered) throw new Error("that read was already answered");
  read.answered = true;
  read.answer.resolve(value);
};

export const fakeHost = (): FakeHost => {
  let push: ((item: ConstellationStreamItem | typeof REJECT) => void) | null = null;
  let message = "";
  const waiting = new Set<() => void>();
  const expiring = new Set<() => void>();
  const limits: FakeHost["limits"] = [];
  const statusReads: FakeHost["statusReads"] = [];
  const leadReads: FakeHost["leadReads"] = [];

  const subscribe = () =>
    Stream.callback<ConstellationStreamItem | typeof REJECT>((queue) =>
      Effect.sync(() => {
        push = (item) => void Queue.offerUnsafe(queue, item);
      })
    ).pipe(
      Stream.mapEffect((item) =>
        item === REJECT
          ? Effect.fail(
              new ConstellationRejected({
                findings: [
                  new ConstellationFinding({ code: "E-GONE", message, fix: "Open another" }),
                ],
                graph: null,
                revision: 1,
              })
            )
          : Effect.succeed(item)
      )
    );

  const status = ({ constellationId }: { readonly constellationId: string }) => {
    const read = pending<ConstellationSource | null>(constellationId);

    statusReads.push(read);

    return Effect.promise(() => read.answer.promise).pipe(
      Effect.map(
        (s) =>
          new ConstellationResult({
            summary: "",
            next: "",
            revision: 1,
            sequence: null,
            constellation: s?.constellation ?? null,
            projections: s?.projections ?? [],
          })
      )
    );
  };

  const subscribeSession = ({ sessionId }: { readonly sessionId: string }) => {
    const read = pending<SessionStreamItem>(sessionId);

    leadReads.push(read);

    return Stream.fromEffect(Effect.promise(() => read.answer.promise));
  };

  const calls = {
    // SAFETY: follow subscribes as a Stream (AsQueue false), which is what this returns.
    "constellation.subscribe": subscribe as DaemonClient["constellation.subscribe"],
    // SAFETY: follow reads the status as an Effect; only its constellation and projections.
    "constellation.status": status as DaemonClient["constellation.status"],
    // SAFETY: follow takes the first item of the session stream; that is all this returns.
    subscribeSession: subscribeSession as DaemonClient["subscribeSession"],
  };

  return {
    // SAFETY: follow calls only these three; nothing else on the client is touched.
    client: calls as DaemonClient,
    statusReads,
    leadReads,
    snapshot: (source) =>
      push?.(
        ConstellationStreamItem.cases.Snapshot.make({
          sequence: Sequence.make(1),
          constellation: source.constellation,
          projections: source.projections,
          proposals: [],
          progress: [],
          messages: [],
          digests: [],
          handovers: [],
        })
      ),
    reject: (m) => {
      message = m;
      push?.(REJECT);
    },
    later: (run) => {
      waiting.add(run);

      return () => void waiting.delete(run);
    },
    limits,
    deadline: (run, ms) => {
      limits.push(ms);
      expiring.add(run);

      return () => void expiring.delete(run);
    },
    expire: () => {
      const due = [...expiring];

      expiring.clear();

      for (const run of due) run();
    },
    fire: () => {
      const due = [...waiting];

      waiting.clear();

      for (const run of due) run();
    },
  };
};

/** Lets the stream and the promises behind it run; nothing here waits on the clock. */
export const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** Observe each publication from one subscription through the same store as the app. */
export const observeFeed = (
  client: DaemonClient,
  constellationId: string,
  publish: (value: Followed) => void
) => {
  const store = watchStore(constellationId);
  const ask = store.open({ hostId: "mac", constellationId, epoch: 1 });

  store.subscribe(() => {
    const value = lastFollowed(store.get(), constellationId);

    if (value !== null) publish(value);
  });

  return follow(client, ask, store.step);
};
