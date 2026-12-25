/** V-431 (ENG-1643): who views a session is held from the agents that session is hidden from. */
import { expect, test } from "bun:test";
import {
  Actor,
  DomainEvent,
  SessionId,
  SharePresenceEntry,
  ShareRpcs,
  ShareTarget,
} from "@polaris/protocol";
import { Effect, Layer, Stream } from "effect";
import { Headers } from "effect/http";
import { Rpc, RpcMessage } from "effect/rpc";
import { session } from "../constellation/delivery/testing.ts";
import { ONE, sweepingEvents, TWO } from "../constellation/sweeps/testing.ts";
import { CID, LEAD } from "../engine/constellation.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { type Actor as Caller, ConnectionActor, userActor } from "../transport/actor.ts";
import { ShareNotifications } from "./notifications.ts";
import { ShareRpcsLive } from "./rpc.ts";
import { sharePresence } from "./presence.ts";
import { NO_TARGETS, Shares } from "./service.ts";

const target = (sessionId: SessionId) => ShareTarget.cases.Session.make({ sessionId });

const CONSTELLATION = ShareTarget.cases.Constellation.make({ constellationId: CID });

const VIEWER = new SharePresenceEntry({
  actor: Actor.cases.Client.make({}),
  avatarUrl: null,
  since: "2026-12-24T10:00:00.000Z",
});

// The viewer has it open, closes it and opens it again.
const SEEN = [[VIEWER], [], [VIEWER]];

const agent = (sessionId: SessionId): Caller => ({ kind: "agentSession", sessionId });

const UNKNOWN: Caller = { kind: "agentUnattributed", harnessServer: "codex" };

const heard = (caller: Caller, of: ShareTarget, sweeping = true) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* (yield* EventStore).commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            ...[LEAD, ONE, TWO].map((id) =>
              DomainEvent.cases.SessionCreated.make({ session: session(id) })
            ),
            ...(sweeping ? sweepingEvents() : []),
          ]),
      });
      const watch = yield* ShareRpcs.accessHandler("shares.watchPresence");

      const stream = watch(
        { target: of },
        {
          client: new Rpc.ServerClient(1).annotate(ConnectionActor, caller),
          requestId: RpcMessage.RequestId(1),
          headers: Headers.empty,
        }
      );

      if (!Stream.isStream(stream)) throw new Error("Expected a Stream of viewers");

      return yield* Stream.runCollect(stream);
    }).pipe(
      Effect.provide(
        ShareRpcsLive.pipe(
          Layer.provide(
            Layer.merge(
              Layer.mock(Shares)({
                watchPresence: () => Stream.fromIterable(SEEN),
                presence: sharePresence(),
                targets: NO_TARGETS,
                bindTargets: () => undefined,
                sharesOf: () => [],
                guests: {
                  peers: () => [],
                  admit: () => null,
                  serve: () => undefined,
                  ended: () => undefined,
                  watch: () => () => undefined,
                },
              }),
              Layer.mock(ShareNotifications)({
                muted: () => false,
                teammatesFor: () => [],
                registered: () => 0,
                watch: () => () => undefined,
              })
            )
          ),
          Layer.provideMerge(EventStore.layerSqlite(":memory:"))
        )
      )
    )
  );

test.each([
  ["a pair its sibling's session", agent(ONE), target(TWO)],
  ["a pair its Constellation", agent(ONE), CONSTELLATION],
  ["an unidentified agent a pair's session", UNKNOWN, target(TWO)],
])("%s: nobody, once, and no word of later changes", async (_name, caller, of) => {
  expect(await heard(caller, of)).toEqual([[]]);
  expect(await heard(caller, of, false)).toEqual(SEEN);
});

test.each([
  ["the user a pair's session", userActor, target(TWO)],
  ["a pair its own session", agent(ONE), target(ONE)],
  ["the Lead its Constellation", agent(LEAD), CONSTELLATION],
])("%s: every change", async (_name, caller, of) => {
  expect(await heard(caller, of)).toEqual(SEEN);
});
