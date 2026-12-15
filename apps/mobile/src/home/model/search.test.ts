import { expect, test } from "bun:test";
import type { HostStreamItem } from "@polaris/protocol";
import { applyHostItem, emptyHostFeed } from "../feed/fold.ts";
import {
  commandApproval,
  constellation,
  minutesAgo,
  session,
  snapshot,
  summary,
  synchronized,
  workspace,
} from "../fixtures.testing.ts";
import { buildHome, type HomeHost, type HomeRow } from "./home.ts";
import { searchHome } from "./search.ts";

const host = (name: string, items: ReadonlyArray<HostStreamItem>): HomeHost => ({
  hostId: name,
  name,
  connection: "connected",
  followed: { state: items.reduce(applyHostItem, emptyHostFeed), seen: true, error: null },
});

const keys = (rows: ReadonlyArray<HomeRow>) => rows.map((row) => row.key.split("/").at(-1));

const home = buildHome(
  [
    host("Mac Studio", [
      snapshot({
        workspaces: [workspace("w1", "polaris"), workspace("w2", "nj-homes")],
        sessions: [
          summary(session({ id: "spike", title: "Relay spike", state: "needs-you" }), [
            commandApproval("spike", "r1", "cargo build", minutesAgo(4)),
          ]),
          summary(session({ id: "form", title: "Intake form", workspaceId: "w2" })),
          summary(session({ id: "lead", title: "Overhaul lead", state: "working" })),
          summary(session({ id: "relay", title: "Relay load test", state: "working" })),
        ],
        constellations: [constellation("overhaul", "lead")],
      }),
      synchronized(),
    ]),
  ],
  null
);

const found = (query: string) => {
  const { sections } = searchHome(home, query).home;

  return {
    needsYou: keys(sections.needsYou),
    working: keys(sections.working),
    recent: keys(sections.recent),
  };
};

test("a query keeps the rows whose title has it, in every section, whatever the case", () => {
  expect(found("RELAY")).toEqual({ needsYou: ["spike"], working: ["relay"], recent: [] });
});

test("a workspace's name finds its agent sessions", () => {
  expect(found("nj-homes")).toEqual({ needsYou: [], working: [], recent: ["form"] });
});

test("every word must match, across fields", () => {
  expect(found("relay studio load").working).toEqual(["relay"]);
  expect(found("relay intake")).toEqual({ needsYou: [], working: [], recent: [] });
});

test("a constellation is found by its lead's title", () => {
  expect(found("overhaul lead").working).toEqual(["overhaul"]);
});

test("no query, or only spaces, leaves Home as it was", () => {
  expect(searchHome(home, "  ")).toEqual({ home, noMatches: false });
});

test("a query nothing matches says so, and only then", () => {
  expect(searchHome(home, "zebra").noMatches).toBe(true);
  expect(searchHome(home, "relay").noMatches).toBe(false);
});

test("an empty Home keeps its own empty state under a query", () => {
  const none = buildHome([], null);

  expect(searchHome(none, "relay")).toEqual({ home: none, noMatches: false });
});
