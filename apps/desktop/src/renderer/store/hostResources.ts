/**
 * A Host's resources as its feed carries them (C1-R): declared resources, held leases and
 * queued requests, folded from `Resource*` events over the Snapshot's arrays. Settings → Hosts
 * reads it to know when to ask again; the cap and overdue holds come from `host.resources.get`.
 */
import type { HostResource, ResourceEvent, ResourceLease } from "@polaris/protocol";
import { Match } from "effect";

/** A request waiting in a resource's FIFO queue. */
export interface QueuedRequest {
  readonly resource: string;
  readonly sessionId: string | null;
  readonly attemptId: string | null;
  /** When it joined the queue. */
  readonly since: string;
}

export interface HostResources {
  readonly resources: ReadonlyMap<string, HostResource>;
  readonly leases: ReadonlyMap<string, ResourceLease>;
  /** Queued requests by request id. */
  readonly queued: ReadonlyMap<string, QueuedRequest>;
}

/** The reserved resource whose leases are the Host's worker slots (C1-M). */
export const WORKER_SLOTS = "__workers";

/** Where a worker's Attempt stands in the slot queue here, first is 0; null when it isn't in it. */
export const slotQueueOf = (
  state: HostResources,
  attempt: { readonly id: string; readonly sessionId: string }
): { readonly since: string; readonly place: number } | null => {
  const waiters = [...state.queued.values()].filter((q) => q.resource === WORKER_SLOTS);

  const place = waiters.findIndex(
    (q) => q.attemptId === attempt.id || (q.attemptId === null && q.sessionId === attempt.sessionId)
  );

  const waiter = waiters[place];

  return waiter === undefined ? null : { since: waiter.since, place };
};

/** Since when a worker's Attempt has waited for a slot on this Host; null when it isn't. */
export const slotWaitOf = (
  state: HostResources,
  attempt: { readonly id: string; readonly sessionId: string }
): string | null => slotQueueOf(state, attempt)?.since ?? null;

/** Since when a worker's Attempt has held a slot on this Host; null when it doesn't. */
export const slotHeldOf = (
  state: HostResources,
  attempt: { readonly id: string; readonly sessionId: string }
): string | null => {
  for (const lease of state.leases.values()) {
    if (lease.resource !== WORKER_SLOTS) continue;

    if (
      lease.attemptId === attempt.id ||
      (lease.attemptId == null && lease.sessionId === attempt.sessionId)
    )
      return lease.acquiredAt;
  }

  return null;
};

export const resourcesFromSnapshot = (
  resources: ReadonlyArray<HostResource> = [],
  leases: ReadonlyArray<ResourceLease> = []
): HostResources => ({
  resources: new Map(resources.map((r) => [r.name, r])),
  leases: new Map(leases.map((l) => [l.id, l])),
  queued: new Map(),
});

const without = <V>(map: ReadonlyMap<string, V>, key: string) => {
  const next = new Map(map);

  next.delete(key);

  return next;
};

const withKey = <V>(map: ReadonlyMap<string, V>, key: string, value: V) =>
  new Map(map).set(key, value);

export const applyResourceEvent = (
  state: HostResources,
  event: ResourceEvent,
  at: string
): HostResources =>
  Match.value(event).pipe(
    Match.tagsExhaustive({
      ResourceDeclared: ({ resource }) => ({
        ...state,
        resources: withKey(state.resources, resource.name, resource),
      }),
      ResourceRemoved: ({ resource }) => ({
        ...state,
        resources: without(state.resources, resource),
      }),
      ResourceLeaseQueued: ({ requestId, resource, sessionId, attemptId }) => ({
        ...state,
        queued: withKey(state.queued, requestId, {
          resource,
          sessionId: sessionId ?? null,
          attemptId: attemptId ?? null,
          since: at,
        }),
      }),
      ResourceLeaseCanceled: ({ requestId }) => ({
        ...state,
        queued: without(state.queued, requestId),
      }),
      // A lease's id is its queued request id.
      ResourceLeased: ({ lease }) => ({
        ...state,
        leases: withKey(state.leases, lease.id, lease),
        queued: without(state.queued, lease.id),
      }),
      ResourceReleased: ({ leaseId }) => ({ ...state, leases: without(state.leases, leaseId) }),
    })
  );
