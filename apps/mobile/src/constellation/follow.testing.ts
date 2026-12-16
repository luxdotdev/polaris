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
import { follow, watchStore } from "./follow.ts";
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
  if (read === undefined || read.answered) return;
  read.answered = true;
  read.answer.resolve(value);
};

export const fakeHost = (): FakeHost => {
  let push: ((item: ConstellationStreamItem | typeof REJECT) => void) | null = null;
  let message = "";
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
  };
};

/** Lets the stream, the 150 ms re-read timer and the promises behind them run. */
export const settle = async (ms = 0) => {
  await new Promise((resolve) => setTimeout(resolve, ms));

  for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0));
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
