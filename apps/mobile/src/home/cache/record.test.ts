import { describe, expect, test } from "bun:test";
import type { HostStreamItem } from "@polaris/protocol";
import { applyHostItem, emptyHostFeed } from "../feed/fold.ts";
import {
  commandApproval,
  constellation,
  minutesAgo,
  NOW,
  question,
  session,
  snapshot,
  summary,
  synchronized,
  workspace,
} from "../fixtures.testing.ts";
import { buildHome, type HomeHost } from "../model/home.ts";
import {
  type CachedHost,
  MAX_AGE_MS,
  MAX_RECORD_CHARS,
  parseRecord,
  recordText,
} from "./record.ts";

const feed = (items: ReadonlyArray<HostStreamItem>) => items.reduce(applyHostItem, emptyHostFeed);

const cached = (input: Parameters<typeof snapshot>[0]): CachedHost => ({
  name: "Vega Studio",
  state: feed([snapshot(input), synchronized()]),
});

const text = (host: CachedHost, now = NOW) => {
  const written = recordText("h1", host, now);

  if (written === null) throw new Error("the record was too long to keep");

  return written;
};

const busy = cached({
  workspaces: [workspace("w1", "polaris"), workspace("w2", "relay", true)],
  sessions: [
    summary(session({ id: "lead", state: "working", celestial: "io" })),
    summary(session({ id: "asks", state: "needs-you", workspaceId: "w2" }), [
      question("asks", "q1", "Ship the SECRET-QUESTION?", ["Yes"], minutesAgo(20)),
    ]),
    summary(session({ id: "runs", state: "needs-you" }), [
      commandApproval("runs", "r1", "SECRET-COMMAND --force", minutesAgo(40)),
    ]),
    summary(session({ id: "works", state: "working", updatedAt: minutesAgo(3) })),
    summary(
      session({
        id: "ended",
        updatedAt: minutesAgo(90),
        lastReplyPreview: "SECRET-REPLY",
        lastError: "SECRET-ERROR",
      })
    ),
  ],
  constellations: [constellation("c1", "lead")],
});

const home = ({ name, state }: CachedHost) => {
  const host: HomeHost = {
    hostId: "h1",
    name,
    connection: "connected",
    followed: { state, seen: true, error: null },
  };

  const { sections, chips } = buildHome([host], null);

  const drawn = Object.entries(sections).map(([section, rows]) => [
    section,
    rows.map((row) => [row.key, row.since]),
  ]);

  return { drawn, chips };
};

describe("a Host's record", () => {
  test("draws the same rows in the same places as the feed it was kept from", () => {
    const back = parseRecord("h1", text(busy), NOW);

    expect(back?.name).toBe("Vega Studio");
    expect(back === null ? null : home(back)).toEqual(home(busy));
  });

  test("keeps no request, reply, error or path, and gives nothing to answer", () => {
    const written = text(busy);

    expect(written).not.toContain("SECRET");
    expect(written).not.toContain("/code");
    const back = parseRecord("h1", written, NOW);

    expect(back?.state.sessions.get("runs")?.asked).toBe("command");
    expect(back?.state.sessions.get("ended")?.asked).toBeNull();
    expect([...(back?.state.sessions.values() ?? [])].flatMap((e) => e.pendingApprovals)).toEqual(
      []
    );
  });

  test.each([
    ["missing", () => null],
    ["empty", () => ""],
    ["cut short", (written: string) => written.slice(0, written.length / 2)],
    ["another version's", (written: string) => written.replace('"version":1', '"version":0')],
    ["without its sessions", (written: string) => written.replace('"sessions"', '"gone"')],
    ["in a state it can't be in", (written: string) => written.replace('"working"', '"dancing"')],
    ["too long", (written: string) => written + " ".repeat(MAX_RECORD_CHARS)],
  ])("a file that is %s reads as nothing known", (_, broken) => {
    expect(parseRecord("h1", broken(text(busy)), NOW)).toBeNull();
  });

  test("another Host's file, or one a week old, reads as nothing known", () => {
    expect(parseRecord("h2", text(busy), NOW)).toBeNull();
    expect(parseRecord("h1", text(busy), NOW + MAX_AGE_MS)).not.toBeNull();
    expect(parseRecord("h1", text(busy), NOW + MAX_AGE_MS + 1)).toBeNull();
  });

  test("a Host with thousands of sessions keeps a bounded file, what needs you first", () => {
    const sessions = Array.from({ length: 3_000 }, (_, i) =>
      summary(session({ id: `s${i}`, title: "t".repeat(5_000), updatedAt: minutesAgo(i) }))
    );

    const waiting = summary(
      session({ id: "waits", state: "needs-you", updatedAt: minutesAgo(9_000) }),
      [commandApproval("waits", "r1", "ls", minutesAgo(9_000))]
    );

    const written = text(cached({ sessions: [...sessions, waiting] }));
    const back = parseRecord("h1", written, NOW);

    expect(written.length).toBeLessThan(MAX_RECORD_CHARS);
    expect([...(back?.state.sessions.keys() ?? [])].slice(0, 2).map(String)).toEqual([
      "waits",
      "s0",
    ]);
  });
});
