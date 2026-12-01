/**
 * Plan Limits from OpenCode's `GET /api/experimental/usage/limits`: one read when a session
 * opens, and one after a Turn when the last is five minutes old. No timer. The server
 * answers from its own sign-in; Polaris never sees a credential (ADR 0001).
 */
import { Effect } from "effect";
import { fromUsageLimits } from "../limits/opencode.ts";
import type { PlanLimitReporter } from "../limits/PlanLimitReporter.ts";
import { inLocation, type OpenCodeClient } from "./Client.ts";
import * as P from "./protocol.ts";

const decodeLimits = P.dataDecoder(P.UsageLimits);

export const REFRESH_AFTER_MS = 5 * 60_000;

/** Reads for one session; without a reporter (tests, the bench) it reads nothing. */
export const limitsReader = (
  client: OpenCodeClient,
  cwd: string,
  sink: PlanLimitReporter["Service"] | undefined,
  now: () => number = Date.now
) => {
  let last = 0;

  /** A failure, or a user who isn't signed in to OpenCode's console, only means no value. */
  const read = Effect.suspend(() => {
    if (sink === undefined) return Effect.void;
    last = now();

    return client.get(inLocation("/api/experimental/usage/limits", cwd)).pipe(
      Effect.map((payload) => {
        const limits = decodeLimits(payload);

        if (limits !== null) sink.report(fromUsageLimits(limits, new Date(now()).toISOString()));
      }),
      Effect.ignore
    );
  });

  return {
    atOpen: read,
    afterTurn: Effect.suspend(() => (now() - last >= REFRESH_AFTER_MS ? read : Effect.void)),
  };
};
