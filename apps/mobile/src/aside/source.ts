/**
 * The Aside RPCs (`aside.ask`, `aside.stop`, `aside.clear`) on a Host's live connection, with
 * their refusals as the sheet reads them. The answers arrive on the session's own feed.
 */
import type { LiveSource } from "@polaris/client/resume";
import {
  type AsideEntryId,
  type AsideId,
  AsideRefused,
  type SessionId,
  Unsupported,
} from "@polaris/protocol";
import { Data, Effect, Schema } from "effect";
import type { ThreadClient } from "../thread/source.ts";

export type AsideRefusal = AsideRefused["reason"];

/** Why an Aside call failed: refused with a reason, the Host lacks Asides, or anything else. */
export class AsideFailure extends Data.TaggedError("AsideFailure")<{
  readonly message: string;
  readonly refused: AsideRefusal | null;
  /** The Host's Daemon doesn't answer Asides. */
  readonly unsupported: boolean;
}> {}

export interface AsideSource {
  readonly ask: (
    sessionId: SessionId,
    question: string
  ) => Effect.Effect<{ readonly asideId: AsideId; readonly entryId: AsideEntryId }, AsideFailure>;
  readonly stop: (sessionId: SessionId, entryId: AsideEntryId) => Effect.Effect<void, AsideFailure>;
  readonly clear: (sessionId: SessionId) => Effect.Effect<void, AsideFailure>;
}

const failed = (
  message: string,
  fields: { readonly refused?: AsideRefusal; readonly unsupported?: boolean } = {}
) =>
  new AsideFailure({
    message,
    refused: fields.refused ?? null,
    unsupported: fields.unsupported ?? false,
  });

/** The call on the latest connection, its errors as `AsideFailure`s. */
const onClient = <A, E extends { readonly message: string }>(
  live: LiveSource<ThreadClient>,
  call: (client: ThreadClient) => Effect.Effect<A, E>
): Effect.Effect<A, AsideFailure> =>
  Effect.flatMap(live.next(0), ({ client }) => call(client)).pipe(Effect.mapError(failureOf));

const isRefused = Schema.is(AsideRefused);

const isUnsupported = Schema.is(Unsupported);

const failureOf = (error: { readonly message: string }): AsideFailure => {
  if (isRefused(error)) return failed(error.message, { refused: error.reason });

  if (isUnsupported(error)) return failed("unsupported", { unsupported: true });

  return failed(error.message === "" ? "failed" : error.message);
};

export const daemonAsideSource = (live: LiveSource<ThreadClient>): AsideSource => ({
  ask: (sessionId, question) =>
    onClient(live, (client) => client["aside.ask"]({ sessionId, question })),
  stop: (sessionId, entryId) =>
    onClient(live, (client) => client["aside.stop"]({ sessionId, entryId })),
  clear: (sessionId) => onClient(live, (client) => client["aside.clear"]({ sessionId })),
});
