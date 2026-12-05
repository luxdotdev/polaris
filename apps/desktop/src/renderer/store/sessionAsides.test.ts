import { describe, expect, test } from "bun:test";
import {
  Aside,
  AsideAnswerer,
  AsideEntry,
  AsideEntryId,
  AsideId,
  DomainEvent,
  SessionStreamItem,
} from "@polaris/protocol";
import { envelope, session, sessionId, seq, turn } from "./fixtures.testing.ts";
import { applySessionItems, emptySessionModel, type SessionModel } from "./sessionModel.ts";

const asideId = AsideId.make("aside-1");

const entryId = AsideEntryId.make("entry-1");

const answeredBy = AsideAnswerer.make({ harness: "claude-code", model: null });

const at = "2026-12-05T10:00:00.000Z";

const answering = AsideEntry.make({
  id: entryId,
  question: "Why the retry?",
  answer: "",
  answeredBy,
  status: "answering",
  error: null,
  askedAt: at,
  endedAt: null,
});

const snapshot = (asides: ReadonlyArray<Aside>) =>
  SessionStreamItem.cases.Snapshot.make({
    sequence: seq(1),
    session,
    turns: [{ turn, items: [], subagents: [] }],
    pendingApprovals: [],
    asides,
  });

const event = (n: number, e: DomainEvent) =>
  SessionStreamItem.cases.Event.make({ envelope: envelope(n, e) });

const delta = (text: string, entry = entryId) =>
  SessionStreamItem.cases.AsideDelta.make({ asideId, entryId: entry, text });

const asked = event(
  2,
  DomainEvent.cases.AsideAsked.make({
    sessionId,
    asideId,
    entryId,
    question: "Why the retry?",
    answeredBy,
    askedAt: at,
  })
);

const entryOf = (model: SessionModel) => model.asides?.[0]?.entries[0];

describe("a session's Aside in the renderer", () => {
  test("an answer streams in from deltas, then the committed text replaces it", () => {
    const streaming = applySessionItems(emptySessionModel, [
      snapshot([]),
      asked,
      delta("Because "),
      delta("the socket drops."),
    ]);

    expect([entryOf(streaming)?.status, entryOf(streaming)?.answer]).toEqual([
      "answering",
      "Because the socket drops.",
    ]);

    const done = applySessionItems(streaming, [
      event(
        3,
        DomainEvent.cases.AsideAnswered.make({
          sessionId,
          asideId,
          entryId,
          answer: "Because the socket drops on sleep.",
          endedAt: at,
        })
      ),
      delta(" late"),
    ]);

    expect([entryOf(done)?.status, entryOf(done)?.answer]).toEqual([
      "answered",
      "Because the socket drops on sleep.",
    ]);
  });

  test("a resync's snapshot brings back an Aside still answering, and the text so far follows it", () => {
    const open = Aside.make({
      id: asideId,
      sessionId,
      openedAt: at,
      clearedAt: null,
      entries: [answering],
    });

    const model = applySessionItems(emptySessionModel, [snapshot([open]), delta("So far")]);

    expect(entryOf(model)?.answer).toBe("So far");
  });

  test("a resubscribe drops the live text held before, so the Daemon's text so far never doubles", () => {
    const open = Aside.make({
      id: asideId,
      sessionId,
      openedAt: at,
      clearedAt: null,
      entries: [answering],
    });

    const before = applySessionItems(emptySessionModel, [snapshot([open]), delta("Because ")]);

    const after = applySessionItems(before, [
      snapshot([open]),
      SessionStreamItem.cases.Synchronized.make({ sequence: seq(1) }),
      delta("Because the socket"),
      delta(" drops."),
    ]);

    expect(entryOf(after)?.answer).toBe("Because the socket drops.");
  });

  test("a delta for an entry the model doesn't know changes nothing", () => {
    const model = applySessionItems(emptySessionModel, [snapshot([]), asked]);

    expect(applySessionItems(model, [delta("stray", AsideEntryId.make("other"))])).toBe(model);
  });

  test("clearing keeps the Aside, closed, and a later question opens another", () => {
    const model = applySessionItems(emptySessionModel, [
      snapshot([]),
      asked,
      event(3, DomainEvent.cases.AsideCleared.make({ sessionId, asideId, clearedAt: at })),
      event(
        4,
        DomainEvent.cases.AsideAsked.make({
          sessionId,
          asideId: AsideId.make("aside-2"),
          entryId: AsideEntryId.make("entry-2"),
          question: "And the timeout?",
          answeredBy,
          askedAt: at,
        })
      ),
    ]);

    expect(model.asides?.map((a) => [a.id, a.clearedAt])).toEqual([
      ["aside-1", at],
      ["aside-2", null],
    ]);
  });
});
