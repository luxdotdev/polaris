/** Reading a Logbook from the store: one page, or a feed of pages as it grows. */
import { type ConstellationFinding, type LogbookEntry, type LogbookPage } from "@polaris/protocol";
import { Effect, Predicate, Stream } from "effect";
import type { ConstellationBinding } from "../../engine/constellation.inputs.ts";
import { type ConstellationRecord, graphEvent } from "../../store/constellation.ts";
import type { EventStore } from "../../store/EventStore.ts";
import type { ReadModel } from "../../store/model.ts";
import { finding, refusal } from "../decision.ts";
import { foldLogbook, type LogbookEvent, type LogbookFold, stepLogbook } from "./fold.ts";
import { withWorkerText } from "../statusPrivacy.ts";
import { projectEntry } from "./privacy.ts";
import { inScope, logbookPage, logbookRefusal, type LogbookScope } from "./page.ts";

type Store = EventStore["Service"];

/** A refused reader gets the finding alone: the graph in a refusal would show what it may not read. */
const denied = (refused: ConstellationFinding) => refusal(undefined, [refused]);

const admit = (
  binding: ConstellationBinding,
  record: ConstellationRecord | undefined,
  scope: LogbookScope,
  sessions: ReadModel["sessions"]
) => {
  if (record === undefined)
    return Effect.fail(
      refusal(undefined, [
        finding("E-NOT-FOUND", "The constellation does not exist", "Start it with plan."),
      ])
    );

  const refused = logbookRefusal(binding, record, scope, sessions);

  return refused === null ? Effect.succeed(record) : Effect.fail(denied(refused));
};

/** The whole log folded at the store's current sequence, after the read is admitted. */
const folded = Effect.fn("Logbook.fold")(function* (
  store: Store,
  binding: ConstellationBinding,
  scope: LogbookScope,
  observe?: Parameters<typeof foldLogbook>[1]
) {
  const model = yield* store.model;

  const record = yield* admit(
    binding,
    model.constellations.get(scope.constellationId),
    scope,
    model.sessions
  );

  const envelopes = yield* store
    .readConstellationEvents({
      constellationId: scope.constellationId,
      after: 0,
      upTo: model.sequence,
    })
    .pipe(
      Effect.mapError((error) =>
        refusal(record, [finding("E-STORE", error.message, "Read the Logbook again.")])
      )
    );

  const events = envelopes.flatMap((envelope): ReadonlyArray<LogbookEvent> => {
    const event = graphEvent(envelope.event);

    return event === null
      ? []
      : [{ sequence: envelope.sequence, occurredAt: envelope.occurredAt, event }];
  });

  return { ...foldLogbook(events, observe), cut: model.sequence, sessions: model.sessions };
});

/** One page: every Attempt boundary, and the entries after `scope.since`. */
export const readLogbook = Effect.fn("Logbook.read")(function* (
  store: Store,
  binding: ConstellationBinding,
  scope: LogbookScope,
  observe?: Parameters<typeof foldLogbook>[1]
) {
  const { fold, entries, cut, sessions } = yield* folded(store, binding, scope, observe);

  return logbookPage(fold, entries, scope, cut, sessions);
});

/** Admit only rows in the page, preserving the source at the event that wrote each row. */
const boundPage = (store: Store, binding: ConstellationBinding, scope: LogbookScope) =>
  withWorkerText(store, binding, (allow) => {
    const projected: Array<LogbookEntry> = [];

    const observe: Parameters<typeof foldLogbook>[1] =
      allow === undefined
        ? undefined
        : (before, { event }, entries, after) => {
            for (const entry of inScope(entries, scope))
              projected.push(projectEntry(allow, before, after, event, entry));
          };

    const result = Effect.map(
      folded(store, binding, scope, observe),
      ({ fold, entries, cut, sessions }) => ({
        fold,
        cut,
        page: logbookPage(fold, allow === undefined ? entries : projected, scope, cut, sessions),
      })
    );

    return allow === undefined
      ? result
      : result.pipe(Effect.mapError((error) => refusal(undefined, error.findings)));
  });

export const readBoundLogbook = (
  store: Store,
  binding: ConstellationBinding,
  scope: LogbookScope
) => Effect.map(boundPage(store, binding, scope), (start) => start.page);

/** What a boundary list looks like, to tell whether a later one differs. */
const boundaryKey = (page: LogbookPage) =>
  page.attempts.map((a) => `${a.attemptId}:${a.state}:${a.endedAt}`).join("|");

/**
 * The feed: subscribe before the cut, send the read's page, then one page per committed event
 * that adds an entry in scope or changes a boundary. It ends refused once the reader loses access.
 */
export const subscribeLogbook = (
  store: Store,
  binding: ConstellationBinding,
  scope: LogbookScope
) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* store.subscribe({
        filter: (item) =>
          Predicate.isTagged(item, "Event") &&
          graphEvent(item.envelope.event)?.constellationId === scope.constellationId,
      });

      const start = yield* boundPage(store, binding, scope);
      const first = start.page;

      // One consumer drains this stream in order, so the fold it carries is kept here.
      let fold: LogbookFold = start.fold;
      let boundaries = boundaryKey(first);

      const next = Effect.fn("Logbook.next")(function* (envelope: LogbookEvent) {
        const before = fold.record;
        const step = stepLogbook(fold, envelope);
        fold = step.fold;

        const model = yield* store.model;
        const record = fold.record;

        const refused =
          record === undefined ? null : logbookRefusal(binding, record, scope, model.sessions);

        if (refused !== null) return yield* denied(refused);

        // Only what this event added, and still nothing at or before a `since` ahead of the log.
        const entries = inScope(step.entries, scope);

        const page = yield* withWorkerText(store, binding, (allow) =>
          Effect.sync(() =>
            logbookPage(
              fold,
              allow === undefined || record === undefined
                ? entries
                : entries.map((row) =>
                    projectEntry(allow, before ?? record, record, envelope.event, row)
                  ),
              scope,
              envelope.sequence,
              model.sessions
            )
          )
        );

        const key = boundaryKey(page);

        if (page.entries.length === 0 && key === boundaries) return [];
        boundaries = key;

        return [page];
      });

      const live = subscription.pipe(
        Stream.mapEffect((item) => {
          if (!Predicate.isTagged(item, "Event") || item.envelope.sequence <= start.cut)
            return Effect.succeed<ReadonlyArray<LogbookPage>>([]);

          const event = graphEvent(item.envelope.event);

          return event === null
            ? Effect.succeed<ReadonlyArray<LogbookPage>>([])
            : next({
                sequence: item.envelope.sequence,
                occurredAt: item.envelope.occurredAt,
                event,
              });
        }),
        Stream.flatMap((pages) => Stream.fromIterable(pages))
      );

      return Stream.concat(Stream.make(first), live);
    })
  );
