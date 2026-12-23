import type { SessionId, Turn } from "@polaris/protocol";
import { Effect } from "effect";
import type { EventStore } from "../store/EventStore.ts";
import { CommitIdentities } from "./identities.ts";
import { coAuthorTrailers, contributors } from "./trailers.ts";

type Store = EventStore["Service"];

/**
 * The `Co-authored-by` trailers for `turns` of a session: its Teammates who sent one of them
 * or wrote a Comment one carried. Empty, reading nothing, while the Host has had no Share.
 */
export const sessionTrailers = Effect.fn("coAuthors.sessionTrailers")(function* (
  store: Store,
  sessionId: SessionId,
  /** Null: all of the session's Turns. */
  only: ReadonlyArray<Pick<Turn, "id" | "commentIds">> | null
) {
  const identities = yield* CommitIdentities;

  if (only?.length === 0 || !(yield* identities.any)) return [];
  const credits = yield* store.credits;
  const turns = only ?? (yield* credits.turns(sessionId));
  const model = yield* store.model;
  const actors = yield* credits.senders(sessionId, model.sequence);
  const people = contributors(turns, actors, model.sessions.get(sessionId)?.comments);

  return coAuthorTrailers(yield* Effect.forEach(people, identities.identify));
});
