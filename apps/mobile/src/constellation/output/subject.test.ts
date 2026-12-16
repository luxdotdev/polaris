import { describe, expect, test } from "bun:test";
import { ConstellationId, SessionId, type SessionWorker } from "@polaris/protocol";
import type { ConstellationListing, SessionEntry } from "../../home/feed/fold.ts";
import { markFor, openOnHost, ownTask, outputSubject, sessionKey } from "./subject.ts";

const listing = (fields: Partial<ConstellationListing>) =>
  // SAFETY: the subject reads only id, state, createdAt, leadSessionId and navigatorSessionId.
  ({
    id: "c1",
    state: "running",
    createdAt: "2026-12-15T10:00:00Z",
    leadSessionId: "lead",
    navigatorSessionId: null,
    ...fields,
  }) as ConstellationListing;

const entry = (id: string, title: string, worker: SessionWorker | null = null) => {
  const read = { session: { id: SessionId.make(id), title, worker } };

  // SAFETY: the subject reads only the session's id, title and worker mark.
  return read as SessionEntry;
};

const hostFeed = (
  hostId: string,
  constellations: ReadonlyArray<ConstellationListing>,
  sessions: ReadonlyArray<SessionEntry>
) => ({
  hostId,
  feed: {
    constellations: new Map(constellations.map((c) => [c.id, c])),
    sessions: new Map(sessions.map((s) => [s.session.id, s])),
  },
});

const feed = (
  constellations: ReadonlyArray<ConstellationListing>,
  sessions: ReadonlyArray<SessionEntry>
) => [hostFeed("h1", constellations, sessions)];

describe("outputSubject", () => {
  const leadEntry = entry("lead", "Release train");

  test("a Lead's Output shows the constellation it leads, as this session", () => {
    expect(outputSubject(feed([listing({})], [leadEntry]), "h1", "lead")).toEqual({
      hostId: "h1",
      constellationId: "c1",
      viewer: { role: "lead", sessionId: "lead", taskId: null },
      leadTitle: "Release train",
      leadSessionId: "lead",
    });
  });

  test("a worker the feed leaves out is found by its own session's mark, led by name", () => {
    const mark = { constellationId: ConstellationId.make("c1") };

    expect(outputSubject(feed([listing({})], [leadEntry]), "h1", "w1", mark)).toEqual({
      hostId: "h1",
      constellationId: "c1",
      viewer: { role: "worker", sessionId: "w1", taskId: null },
      leadTitle: "Release train",
      leadSessionId: "lead",
    });
  });

  test("a worker on Host B whose Lead runs on Host A follows the graph on A", () => {
    const mark = { constellationId: ConstellationId.make("c1") };
    const hostA = hostFeed("A", [listing({})], [leadEntry]);
    const hostB = hostFeed("B", [], []);

    expect(outputSubject([hostB, hostA], "B", "w1", mark)).toEqual({
      hostId: "A",
      constellationId: "c1",
      viewer: { role: "worker", sessionId: "w1", taskId: null },
      leadTitle: "Release train",
      leadSessionId: "lead",
    });
  });

  test("a returning Lead sees its newest live constellation, else its newest completed one", () => {
    const completed = listing({
      id: ConstellationId.make("old"),
      state: "completed",
      createdAt: "2026-12-15T12:00:00Z",
    });

    const running = listing({
      id: ConstellationId.make("new"),
      state: "running",
      createdAt: "2026-12-15T09:00:00Z",
    });

    const archived = listing({
      id: ConstellationId.make("gone"),
      state: "archived",
      createdAt: "2026-12-15T13:00:00Z",
    });

    const older = listing({
      id: ConstellationId.make("older"),
      state: "completed",
      createdAt: "2026-12-14T12:00:00Z",
    });

    const shown = (cs: ReadonlyArray<ConstellationListing>) =>
      outputSubject(feed(cs, [leadEntry]), "h1", "lead")?.constellationId;

    expect(shown([completed, running])).toBe("new");
    expect(shown([older, completed, archived])).toBe("old");
  });

  test("an archived constellation, an inspector and a plain session have no Constellation tab", () => {
    const inspector = { constellationId: ConstellationId.make("c1"), role: "inspector" as const };

    expect(outputSubject(feed([listing({ state: "archived" })], []), "h1", "lead")).toBeNull();
    expect(outputSubject(feed([listing({})], []), "h1", "i1", inspector)).toBeNull();
    expect(outputSubject(feed([listing({})], [entry("s", "Plain")]), "h1", "s")).toBeNull();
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

test("a worker mark read for the previous session is not used for the next one", () => {
  const mark = { constellationId: ConstellationId.make("c1") };
  const read = { key: sessionKey("h1", "w1"), worker: mark };

  expect(markFor(read, sessionKey("h1", "w1"))).toBe(mark);
  expect(markFor(read, sessionKey("h1", "w2"))).toBeNull();
  expect(markFor(read, sessionKey("h2", "w1"))).toBeNull();
});

describe("openOnHost", () => {
  test("a row's open goes to the subject's Host, not another", () => {
    const opened: Array<readonly [string, string]> = [];

    const open = openOnHost("remote-host", (hostId, sessionId) => {
      opened.push([hostId, sessionId]);
    });

    open?.("worker-session");

    expect(opened).toEqual([["remote-host", "worker-session"]]);
  });

  test("no opener stays no opener", () => {
    expect(openOnHost("remote-host", null)).toBeNull();
  });
});
