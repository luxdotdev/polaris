/**
 * A HostConnection over the thread tests' fake Host (`daemon.testing.ts`), for the thread gallery:
 * a dataset's Snapshot and live items, and a switch that drops the connection and brings it back.
 */
import type { DaemonClient } from "@polaris/client/rpc";
import { AsideAnswerer, HostId, HostInfo, Timestamp } from "@polaris/protocol";
import { Effect, Exit, Scope, Stream } from "effect";
import { rememberModels } from "../composer/modelNames.ts";
import type { HostConnection, HostStatus, LiveHost } from "../runtime/hostConnection.ts";
import { NotConnected } from "../runtime/hostConnection.ts";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- dev gallery: the tests' fake Host has no Layer.
import { makeFakeHost, sessionId } from "./daemon.testing.ts";
import { GALLERY_MODELS, type GalleryData, snapshotOf } from "./worstCase.testing.ts";

export interface GalleryHost {
  readonly connection: HostConnection;
  readonly setLive: (live: boolean) => void;
  /** The next send is applied but its answer is lost with the connection: a failed send. */
  readonly dropNextAnswer: () => void;
  readonly close: () => void;
  /** Plays an Aside state on the session (`-polarisDevAside`). */
  readonly playAside: (state: GalleryAside) => Promise<void>;
}

export type GalleryAside = "answering" | "answered" | "failed" | "fallback" | "earlier" | "refused";

const ANSWER =
  "The migration only touches `sessions`: it adds `asides_json` and backfills it empty. " +
  "Nothing reads it until the daemon restarts, so the turn in flight is safe.";

const NO_BLOBS: LiveHost["blobs"] = {
  offer: () => Effect.die("The gallery's Host takes no blobs"),
  take: () => Effect.die("The gallery's Host has no blobs"),
  takeStream: () => Stream.die("The gallery's Host has no blobs"),
};

export const galleryHost = async (
  hostId: string,
  name: string,
  data: GalleryData
): Promise<GalleryHost> => {
  const scope = Scope.makeUnsafe();

  rememberModels(hostId, "claude", GALLERY_MODELS);

  const fake = await Effect.runPromise(
    makeFakeHost({ workspaceName: data.workspaceName }).pipe(Scope.provide(scope))
  );

  const { client } = await Effect.runPromise(fake.live.next(0));
  await Effect.runPromise(fake.push(snapshotOf(data)));

  for (const item of data.live) await Effect.runPromise(fake.push(item));

  const host = new HostInfo({
    hostId: HostId.make(hostId),
    hostname: name,
    platform: "darwin",
    daemonVersion: "0.2.0",
    homeDir: "/Users/aleksandra",
    startedAt: Timestamp.make("2026-10-27T09:00:00.000Z"),
  });

  const live: LiveHost = {
    epoch: 1,
    // SAFETY: the thread calls only ThreadRpcs, which the fake answers; DaemonClient is their superset.
    client: client as DaemonClient,
    blobs: NO_BLOBS,
    host,
    capabilities: ["session.steer", "session.continuity", "session.live-items", "session.asides"],
    shares: [],
  };

  const listeners = new Set<() => void>();
  let on = true;

  // One object per state: useSyncExternalStore loops on a snapshot that is new on every read.
  const statusFor = (connected: boolean): HostStatus => ({
    state: connected ? "connected" : "reconnecting",
    failure: null,
    attempt: connected ? 0 : 3,
    nextAttemptAt: null,
    host,
    capabilities: live.capabilities,
    epoch: 1,
    latencyMs: connected ? 12 : null,
    lastSeenAt: null,
    frontAt: null,
  });

  const statuses = { on: statusFor(true), off: statusFor(false) };
  const status = () => (on ? statuses.on : statuses.off);

  const connection: HostConnection = {
    hostId,
    name,
    route: "dev-bridge",
    teammate: null,
    status,
    live: () => (on ? live : null),
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    // The fake answers only ThreadRpcs: a call to any other RPC is refused like a dropped link.
    run: (use) => {
      if (!on) return Promise.reject(new NotConnected(hostId));

      try {
        return Effect.runPromise(use(live.client));
      } catch {
        return Promise.reject(new NotConnected(hostId));
      }
    },
    retryNow: () => undefined,
    checkAlive: () => undefined,
    close: () => Promise.resolve(),
  };

  return {
    connection,
    setLive: (next) => {
      on = next;
      listeners.forEach((listener) => listener());
    },
    dropNextAnswer: fake.dropNextAnswer,
    playAside: async (state) => {
      const ask = (question: string) =>
        Effect.runPromise(Effect.ignore(client["aside.ask"]({ sessionId: sessionId, question })));

      const answer = (text: string, end?: "answered" | "failed" | "streaming") =>
        Effect.runPromise(fake.answerAside(text, end));

      if (state === "refused") return fake.refuseNextAside("no-runner");

      if (state === "fallback")
        fake.answerWith(new AsideAnswerer({ harness: "codex", model: "gpt-5" }));

      if (state === "earlier") {
        await ask("Which tests cover the relay?");
        await answer("`relay.test.ts` and the contract suite under `apps/relay`.");
        await Effect.runPromise(Effect.ignore(client["aside.clear"]({ sessionId: sessionId })));
      }

      await ask("Does the migration touch anything the turn is using?");

      if (state === "answering") return answer(ANSWER.slice(0, 96), "streaming");

      await answer(
        state === "failed" ? ANSWER.slice(0, 60) : ANSWER,
        state === "failed" ? "failed" : "answered"
      );
    },
    close: () => void Effect.runPromise(Scope.close(scope, Exit.void)),
  };
};
