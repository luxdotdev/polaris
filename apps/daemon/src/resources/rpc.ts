import {
  type CommandId,
  HostResourcesSnapshot,
  ResourceError,
  ResourceLease,
  ResourceRpcs,
} from "@polaris/protocol";
import { Effect, Match, Struct } from "effect";
import type { Rpc } from "effect/rpc";
import { agentCommandId } from "../store/receipts.ts";
import { type Actor, actorOf } from "../transport/actor.ts";
import { lacksUserAccess } from "../userAccess/index.ts";
import { HostResources } from "./service.ts";

/** The one id an agent picks here that commits: its events carry it to every Client (ENG-1779). */
const committedId = (actor: Actor, commandId: CommandId) =>
  Match.value(actor).pipe(
    Match.when({ kind: "user" }, () => commandId),
    Match.when({ kind: "agentSession" }, ({ sessionId }) => agentCommandId(sessionId, commandId)),
    Match.when({ kind: "agentUnattributed" }, () => agentCommandId(null, commandId)),
    Match.exhaustive
  );

const NONE: ReadonlySet<string> = new Set();

/**
 * `snapshot` as an agent is answered it (V-548): the leases its own connection asked for in full,
 * every other one as a held place only. A request's id, session and command are its asker's words.
 */
const agentSnapshot = (snapshot: HostResourcesSnapshot, own: ReadonlySet<string>) => {
  const places = new Map(
    [
      ...snapshot.resourceLeases.map((lease) => lease.id),
      ...snapshot.waiting.map((waiter) => waiter.requestId),
    ].map((id, index) => [id, own.has(id) ? id : `other-${index + 1}`])
  );

  const shownId = (id: string) => places.get(id) ?? "other";

  return HostResourcesSnapshot.make(
    Struct.assign(snapshot, {
      resourceLeases: snapshot.resourceLeases.map((lease) =>
        own.has(lease.id)
          ? lease
          : ResourceLease.make({
              id: shownId(lease.id),
              hostId: lease.hostId,
              resource: lease.resource,
              sessionId: null,
              attemptId: null,
              command: [],
              processId: 0,
              acquiredAt: lease.acquiredAt,
            })
      ),
      waiting: snapshot.waiting.map(({ resource, requestId }) => ({
        resource,
        requestId: shownId(requestId),
      })),
      overdueLeaseIds: snapshot.overdueLeaseIds.map(shownId),
    })
  );
};

export const ResourceRpcsLive = ResourceRpcs.toLayer(
  Effect.gen(function* () {
    const resources = yield* HostResources;
    /** The lease requests each connection made itself, new on this Host when it asked. */
    const asked = new WeakMap<Rpc.ServerClient, Set<string>>();

    const known = (requestId: string) =>
      Effect.map(
        resources.get,
        (snapshot) =>
          snapshot.resourceLeases.some((lease) => lease.id === requestId) ||
          snapshot.waiting.some((waiter) => waiter.requestId === requestId)
      );

    /** The user's Clients are answered the whole snapshot, an agent its own part. */
    const answered = <E>(
      client: Rpc.ServerClient,
      answer: Effect.Effect<HostResourcesSnapshot, E>
    ) =>
      actorOf(client).kind === "user"
        ? answer
        : Effect.map(answer, (snapshot) => agentSnapshot(snapshot, asked.get(client) ?? NONE));

    return {
      "host.resources.get": (_, { client }) => answered(client, resources.get),
      "host.resources.declare": ({ commandId, name, capacity, holdLimitMs }, { client }) =>
        answered(client, resources.declare(commandId, name, capacity ?? 1, holdLimitMs)),
      "host.resources.remove": ({ commandId, name }, { client }) =>
        answered(client, resources.remove(commandId, name)),
      // Without user access, only a lease this connection asked for (ADR 0114).
      "host.resources.release": ({ commandId, leaseId }, { client }) =>
        lacksUserAccess(client.annotations) && asked.get(client)?.has(leaseId) !== true
          ? Effect.fail(
              new ResourceError({ message: "Only the user releases another process's lease" })
            )
          : answered(client, resources.release(committedId(actorOf(client), commandId), leaseId)),
      "host.workers.setCap": ({ commandId, cap }, { client }) =>
        answered(client, resources.setWorkerCap(commandId, cap)),
      "host.resources.acquire": (request, { client }) =>
        Effect.gen(function* () {
          // A request that already exists stays its first asker's: a reconnect can't claim it.
          if (!(yield* known(request.requestId)))
            asked.set(client, (asked.get(client) ?? new Set()).add(request.requestId));

          const lease = yield* resources.acquire(request);

          // A lease another connection asked for answers an agent with its own words, not the asker's.
          return actorOf(client).kind === "user" || asked.get(client)?.has(lease.id) === true
            ? lease
            : ResourceLease.make(
                Struct.assign(lease, {
                  sessionId: request.sessionId,
                  attemptId: null,
                  command: request.command,
                })
              );
        }),
    };
  })
);
