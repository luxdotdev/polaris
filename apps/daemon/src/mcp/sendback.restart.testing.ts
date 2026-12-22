import { join, resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { connectRpc, socketTransport } from "@polaris/client";
import { localEndpoint } from "@polaris/protocol/endpoint";
import { DomainEvent, SessionStreamItem, type Attempt, type Turn } from "@polaris/protocol";
import { Effect, Option, Redacted, Stream } from "effect";
import { HOST } from "../engine/constellation.testing.ts";
import { WORKERS_RESOURCE } from "../resources/model.ts";
import { EventStore } from "../store/EventStore.ts";

const withJournal = <A, E>(file: string, effect: Effect.Effect<A, E, EventStore>) =>
  Effect.runPromise(effect.pipe(Effect.provide(EventStore.layerSqlite(file))));

const verifyLease = Effect.fnUntraced(function* (after: number, attempt: Attempt, turn: Turn) {
  const store = yield* EventStore;

  const events = yield* store.readEvents({
    after,
    upTo: (yield* store.model).sequence,
    sessionId: null,
    eventTypes: ["ResourceLeased", "ResourceReleased", "TurnStarted"],
    includeAllStreams: true,
  });

  const starts = events.filter(
    ({ event }) =>
      DomainEvent.guards.TurnStarted(event) &&
      event.turn.id === turn.id &&
      event.turn.sessionId === attempt.sessionId
  );

  const [start] = starts;

  if (starts.length !== 1 || start === undefined)
    throw new Error(`Expected one TurnStarted for ${turn.id} in this boot, got ${starts.length}`);

  const grant = events.findLast(
    ({ event, sequence }) =>
      sequence < start.sequence &&
      DomainEvent.guards.ResourceLeased(event) &&
      event.lease.resource === WORKERS_RESOURCE &&
      event.lease.hostId === attempt.hostId &&
      event.lease.sessionId === attempt.sessionId &&
      event.lease.attemptId === attempt.id
  );

  if (grant === undefined || !DomainEvent.guards.ResourceLeased(grant.event))
    throw new Error(`No worker lease for ${attempt.id} before TurnStarted at ${start.sequence}`);

  const leaseId = grant.event.lease.id;

  if (
    events.some(
      ({ event, sequence }) =>
        sequence > grant.sequence &&
        sequence < start.sequence &&
        DomainEvent.guards.ResourceReleased(event) &&
        event.leaseId === leaseId
    )
  )
    throw new Error(`Worker lease ${leaseId} was released before TurnStarted at ${start.sequence}`);
});

/** Boot the production Daemon on the pending retry, using only the scripted Harness. */
export const restartForRetry = async (
  root: string,
  attempt: Attempt,
  afterIndex?: number,
  checkJournal = false
) => {
  const matches = (turn: Turn) =>
    afterIndex === undefined ? turn.id === `${attempt.id}:start` : turn.index > afterIndex;

  writeFileSync(join(root, "host-id"), `${HOST}\n`);

  const socket = localEndpoint(root);
  const db = join(root, "state.sqlite");

  const after = checkJournal
    ? await withJournal(
        db,
        Effect.flatMap(EventStore, (store) => Effect.map(store.model, (m) => m.sequence))
      )
    : undefined;

  const daemon = Bun.spawn(
    [process.execPath, resolve(import.meta.dir, "../main.ts"), "serve", "--foreground"],
    {
      env: {
        ...process.env,
        POLARIS_HOME: root,
        POLARIS_HOST_SOCKET: socket,
        POLARIS_BENCH_HARNESS: "1",
        POLARIS_SESSION_ID: undefined,
        POLARIS_BINARY: undefined,
      },
      stdout: "pipe",
      stderr: "pipe",
    }
  );

  let turn: Turn;

  try {
    const reader = daemon.stdout.getReader();
    let logs = "";

    while (!logs.includes("Daemon listening on")) {
      const chunk = await reader.read();

      if (chunk.done)
        throw new Error(`Daemon stopped: ${logs}\n${await new Response(daemon.stderr).text()}`);
      logs += new TextDecoder().decode(chunk.value);
    }

    reader.releaseLock();

    turn = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const transport = yield* socketTransport(socket);
          const { client } = yield* connectRpc(transport);

          yield* client.hello({
            clientName: "sendback-test",
            clientVersion: "0",
            deviceLabel: "test",
            capabilities: ["constellation"],
            // As the Desktop App, which relays a worker Host's outbox (ADR 0114).
            userKey: Redacted.make("a".repeat(64)),
          });

          const found = yield* client
            .subscribeSession({
              sessionId: attempt.sessionId,
              afterSequence: null,
              turnLimit: null,
            })
            .pipe(
              Stream.map((item) => {
                if (SessionStreamItem.guards.Snapshot(item))
                  return item.turns.find((t) => matches(t.turn))?.turn;

                if (
                  SessionStreamItem.guards.Event(item) &&
                  DomainEvent.guards.TurnStarted(item.envelope.event)
                )
                  return item.envelope.event.turn;

                return undefined;
              }),
              Stream.filter((turn) => turn !== undefined && matches(turn)),
              Stream.runHead
            );

          return Option.getOrThrow(found)!;
        })
      ).pipe(Effect.timeout(10000))
    );
  } finally {
    daemon.kill("SIGTERM");
    await daemon.exited;
  }

  if (after !== undefined) await withJournal(db, verifyLease(after, attempt, turn));

  return turn;
};
