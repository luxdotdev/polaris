/** The Models OpenCode lists for a directory, from `GET /api/model`. */
import { Effect, Schedule } from "effect";
import type { HarnessError } from "../HarnessDriver.ts";
import { inLocation, type OpenCodeClient } from "./Client.ts";
import * as P from "./protocol.ts";

const decodeModels = P.dataDecoder(P.Models);

const POLL = Schedule.spaced("250 millis");

/** A directory's first listing is empty while OpenCode loads its catalogue: asked again for 5 s. */
export const readModels = (
  client: OpenCodeClient,
  cwd: string
): Effect.Effect<ReadonlyArray<P.ModelInfo>, HarnessError> =>
  client.get(inLocation("/api/model", cwd)).pipe(
    Effect.map((payload) => decodeModels(payload) ?? []),
    Effect.repeat({ until: (listed) => listed.length > 0, times: 20, schedule: POLL })
  );
