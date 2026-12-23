/** Forgets a session's preview target and screenshot once it is archived or its Workspace removed. */
import type { SessionId } from "@polaris/protocol";
import { Effect, Match, Predicate, Stream } from "effect";
import { EventStore, type LiveItem } from "../../store/EventStore.ts";
import { parentArchived } from "../../subagents/spawn/lifetime.ts";
import type { PreviewTargets } from "./targets.ts";

const endsSessions = (item: LiveItem) =>
  Predicate.isTagged(item, "Event") &&
  Match.value(item.envelope.event).pipe(
    Match.tag("SessionStateChanged", ({ state }) => state === "archived"),
    Match.tag("WorkspaceRemoved", () => true),
    Match.orElse(() => false)
  );

/** Subscribed when this returns, so no session's end after that is missed. */
export const forgetEnded = Effect.fnUntraced(function* (targets: PreviewTargets["Service"]) {
  const store = yield* EventStore;
  const ends = yield* store.subscribe({ filter: endsSessions });

  const prune = Effect.flatMap(store.model, (model) =>
    targets.prune((sessionId: SessionId) => {
      const record = model.sessions.get(sessionId);

      return (
        record !== undefined &&
        record.session.state !== "archived" &&
        !parentArchived(model, record)
      );
    })
  );

  yield* Effect.forkScoped(Stream.runForEach(ends, () => prune));
});
