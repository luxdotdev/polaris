import { DomainEvent, HostStreamItem, SessionStreamItem, SessionSummary } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import {
  envelope,
  seq,
  session,
  sessionId,
  workspace,
} from "../../../desktop/src/renderer/store/fixtures.testing.ts";
import { encodeChunk, FakeRelayHost, type HostRequest } from "./fakeHost.testing.ts";

const hostItem = Schema.encodeSync(Schema.toCodecJson(HostStreamItem));

const sessionItem = Schema.encodeSync(Schema.toCodecJson(SessionStreamItem));

const cursor = Schema.decodeUnknownSync(
  Schema.Struct({ afterSequence: Schema.NullOr(Schema.Int) })
);

const initial = seq(5);

const hostSnapshot = hostItem(
  HostStreamItem.cases.Snapshot.make({
    sequence: initial,
    workspaces: [workspace],
    worktrees: [],
    sessions: [
      new SessionSummary({ session, pendingApprovals: [], lastTurnPreview: null, subagents: [] }),
    ],
    reviewCheckouts: [],
  })
);

const sessionSnapshot = sessionItem(
  SessionStreamItem.cases.Snapshot.make({
    sequence: initial,
    session,
    turns: [],
    pendingApprovals: [],
    comments: [],
    queuedTurns: [],
    asides: [],
  })
);

export const endpoint = () => {
  const subscriptions = new Map<string, HostRequest>();
  const after: Array<[string, number | null]> = [];

  const host = new FakeRelayHost({
    onRequest: async (request) => {
      const { tag, id, payload, wire } = request;

      if (tag !== "subscribeHost" && tag !== "subscribeSession") return;
      const { afterSequence } = cursor(payload);
      subscriptions.set(tag, request);
      after.push([tag, afterSequence]);

      const sync = hostItem(
        HostStreamItem.cases.Synchronized.make({ sequence: seq(afterSequence ?? initial) })
      );

      const snapshot = tag === "subscribeHost" ? hostSnapshot : sessionSnapshot;
      await Effect.runPromise(
        wire.sendJson(encodeChunk(id, afterSequence === null ? [snapshot, sync] : [sync]))
      );
    },
  });

  const renameSession = async (n: number) => {
    const event = envelope(
      n,
      DomainEvent.cases.SessionRenamed.make({ sessionId, title: `Update ${n}` })
    );

    const item = sessionItem(SessionStreamItem.cases.Event.make({ envelope: event }));

    for (const { id, wire } of subscriptions.values()) {
      await Effect.runPromise(wire.sendJson(encodeChunk(id, [item])));
    }
  };

  return { host, after, renameSession };
};
