/** `vulnerabilities.read` with `checkout`: the placed record keeps every stored field (ADR 0146). */
import { expect, test } from "bun:test";
import {
  Actor,
  ConstellationId,
  Dismissal,
  DomainEvent,
  LeadActor,
  LeadDismissal,
  VulnerabilityCheckout,
  VulnerabilityRpcs,
} from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { RpcTest } from "effect/rpc";
import { EventStore } from "../store/EventStore.ts";
import { v } from "./decider.testing.ts";
import { VulnerabilityRpcsLive } from "./rpc.ts";
import { AT, FINDER, finish, HOME, layerAt, record, seed, start } from "./service.testing.ts";

const commit = (...events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

test("R1 finding 9: a read with checkout keeps a user reopen's mark and the last Lead dismissal", async () => {
  const read = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        yield* start(FINDER);
        yield* record(FINDER, "Reopened flaw");
        yield* finish(FINDER);
        yield* commit(
          DomainEvent.cases.VulnerabilityDismissed.make({
            workspaceId: HOME,
            vulnerabilityId: v(1),
            dismissal: new Dismissal({
              reason: "false-positive",
              note: "Guarded upstream",
              by: Actor.cases.Client.make({}),
              at: AT,
              imported: null,
              lead: new LeadDismissal({
                lead: new LeadActor({
                  constellationId: ConstellationId.make("c-lead"),
                  sessionId: FINDER,
                  harness: "claude",
                  model: null,
                }),
                proposedBy: null,
              }),
            }),
          }),
          DomainEvent.cases.VulnerabilityReopened.make({
            workspaceId: HOME,
            vulnerabilityId: v(1),
            actor: Actor.cases.Client.make({}),
          })
        );
        const rpc = yield* RpcTest.makeClient(VulnerabilityRpcs);

        return yield* rpc["vulnerabilities.read"]({
          workspaceId: HOME,
          vulnerabilityId: v(1),
          checkout: VulnerabilityCheckout.cases.All.make({}),
        });
      })
    ).pipe(Effect.provide(Layer.provideMerge(VulnerabilityRpcsLive, layerAt(":memory:"))))
  );

  expect(read.placement).toBeDefined();
  expect(read.reopenedByUser).toBe(true);
  expect(read.lastLeadDismissal).toMatchObject({ note: "Guarded upstream" });
});
