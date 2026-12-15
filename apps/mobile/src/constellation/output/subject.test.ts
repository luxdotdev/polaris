import { describe, expect, test } from "bun:test";
import { ConstellationId, SessionId, type SessionWorker } from "@polaris/protocol";
import type { ConstellationListing, SessionEntry } from "../../home/feed/fold.ts";
import { ownTask, outputSubject } from "./subject.ts";

const listing = (fields: Partial<ConstellationListing>) =>
  // SAFETY: the subject reads only id, state, leadSessionId and navigatorSessionId.
  ({
    id: "c1",
    state: "running",
    leadSessionId: "lead",
    navigatorSessionId: null,
    ...fields,
  }) as ConstellationListing;

const entry = (id: string, title: string, worker: SessionWorker | null = null) => {
  const read = { session: { id: SessionId.make(id), title, worker } };

  // SAFETY: the subject reads only the session's id, title and worker mark.
  return read as SessionEntry;
};

const feed = (
  constellations: ReadonlyArray<ConstellationListing>,
  sessions: ReadonlyArray<SessionEntry>
) => ({
  constellations: new Map(constellations.map((c) => [c.id, c])),
  sessions: new Map(sessions.map((s) => [s.session.id, s])),
});

describe("outputSubject", () => {
  const leadEntry = entry("lead", "Release train");

  test("a Lead's Output shows the constellation it leads, as this session", () => {
    expect(outputSubject(feed([listing({})], [leadEntry]), "lead")).toEqual({
      constellationId: "c1",
      viewer: { role: "lead", sessionId: "lead", taskId: null },
      leadTitle: "Release train",
      leadSessionId: "lead",
    });
  });

  test("a worker the feed leaves out is found by its own session's mark, led by name", () => {
    const mark = { constellationId: ConstellationId.make("c1") };

    expect(outputSubject(feed([listing({})], [leadEntry]), "w1", mark)).toEqual({
      constellationId: "c1",
      viewer: { role: "worker", sessionId: "w1", taskId: null },
      leadTitle: "Release train",
      leadSessionId: "lead",
    });
  });

  test("an archived constellation, an inspector and a plain session have no Constellation tab", () => {
    const inspector = { constellationId: ConstellationId.make("c1"), role: "inspector" as const };

    expect(outputSubject(feed([listing({ state: "archived" })], []), "lead")).toBeNull();
    expect(outputSubject(feed([listing({})], []), "i1", inspector)).toBeNull();
    expect(outputSubject(feed([listing({})], [entry("s", "Plain")]), "s")).toBeNull();
  });
});

test("a worker's own Task is its latest Attempt on that session", () => {
  const attempts = [
    { taskId: "B1", sessionId: "w1", startedAt: "2026-12-15T10:00:00Z" },
    { taskId: "B2", sessionId: "w2", startedAt: "2026-12-15T11:00:00Z" },
    { taskId: "B4", sessionId: "w1", startedAt: "2026-12-15T12:00:00Z" },
  ];

  expect(ownTask(attempts, "w1")).toBe("B4");
  expect(ownTask(attempts, "w3")).toBeNull();
});
