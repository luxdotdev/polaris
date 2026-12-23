import { Effect } from "effect";
import { ServiceError } from "../services.ts";

export const storeError = (what: string) => (cause: unknown) =>
  new ServiceError({ service: "store", message: `failed to ${what}`, cause });

/** A read of the store under its own span, so a Self-Trace names what ran a statement (ENG-1335). */
export const storeRead =
  (action: string, span: string) =>
  <A, E, R>(read: Effect.Effect<A, E, R>) =>
    read.pipe(Effect.mapError(storeError(action)), Effect.withSpan(span));
