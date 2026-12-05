/** The Exposure RPCs (ENG-1091): each acts on the checkout of its Agent Session. */
import { ExposureError, ExposureRpcs, type SessionId } from "@polaris/protocol";
import { Effect, Layer, Stream } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { Exposure } from "./service.ts";

export type CheckoutOf = (sessionId: SessionId) => Effect.Effect<string, ExposureError>;

/** An Agent Session's checkout is its working directory, as Requests reads it. */
export const sessionCheckout =
  (store: EventStore["Service"]): CheckoutOf =>
  (sessionId) =>
    Effect.flatMap(store.model, (model) => {
      const record = model.sessions.get(sessionId);

      return record
        ? Effect.succeed(record.session.cwd)
        : Effect.fail(
            new ExposureError({
              code: "E-INPUT",
              message: `No Agent Session ${sessionId} on this Host.`,
              fix: "Select an Agent Session.",
            })
          );
    });

export const exposureHandlers = (checkoutOf: CheckoutOf) =>
  ExposureRpcs.toLayer(
    Effect.gen(function* () {
      const exposure = yield* Exposure;

      return {
        "exposure.watch": ({ sessionId, environment }) =>
          Stream.unwrap(
            Effect.map(checkoutOf(sessionId), (checkout) => exposure.watch(checkout, environment))
          ),
        // The view's probe is the user's: Remote Origins only under a remembered Origin Approval.
        "exposure.probe": ({ sessionId, service, environment }) =>
          Effect.flatMap(checkoutOf(sessionId), (checkout) =>
            exposure.probe(checkout, service, { kind: "user", sessionId }, environment)
          ).pipe(Effect.map((result) => result.service)),
      };
    })
  );

/** What the Daemon mounts (lazily, `transport/lazyExposure.ts`): checkouts from the event store. */
export const ExposureRpcsLive = Layer.unwrap(
  Effect.gen(function* () {
    const store = yield* EventStore;

    return exposureHandlers(sessionCheckout(store));
  })
);
