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
import { matcherOf, searchHome, searchShared, workspaceOfRow } from "./search.ts";

const host = (name: string, items: ReadonlyArray<HostStreamItem>): HomeHost => ({
  hostId: name,
  name,
  connection: "connected",
  followed: { state: items.reduce(applyHostItem, emptyHostFeed), seen: true, error: null },
});

const keys = (rows: ReadonlyArray<HomeRow>) => rows.map((row) => row.key.split("/").at(-1));

const home = buildHome(
  [
    host("Vega Studio", [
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

test("a constellation with no Navigator is found by its Workspace, which its row carries only by id", () => {
  const hosts = [
    host("Vega Studio", [
      snapshot({
        workspaces: [workspace("w1", "polaris"), workspace("w3", "atlas")],
        sessions: [
          summary(session({ id: "docs", title: "Docs pass" })),
          summary(
            session({ id: "lead", title: "Migration lead", workspaceId: "w3", state: "working" })
          ),
        ],
        constellations: [constellation("migrate", "lead", "w3")],
      }),
      synchronized(),
    ]),
  ];

  const searched = searchHome(buildHome(hosts, null), "atlas", {
    workspaceOf: workspaceOfRow(hosts),
    sharedMatches: 0,
  });

  expect(keys(searched.home.sections.working)).toEqual(["migrate"]);
  expect(searched.noMatches).toBe(false);
});

const invites = [{ title: "Relay hardening", owner: "Maya Okafor" }];

const groups = [
  { owner: "Maya Okafor", rows: [{ title: "Billing export" }, { title: "Relay bench" }] },
  { owner: "Tomas Reyes", rows: [{ title: "Onboarding copy" }] },
];

test("Shared with you is narrowed by the same query, by title or by owner", () => {
  expect(searchShared(invites, groups, matcherOf("relay"))).toEqual({
    invites,
    groups: [{ owner: "Maya Okafor", rows: [{ title: "Relay bench" }] }],
    count: 2,
  });

  expect(searchShared(invites, groups, matcherOf("tomas")).groups).toEqual([
    { owner: "Tomas Reyes", rows: [{ title: "Onboarding copy" }] },
  ]);
});

test("without a query Shared with you is whole", () => {
  expect(searchShared(invites, groups, matcherOf(" "))).toEqual({ invites, groups, count: 4 });
});

test("a query only Shared with you matches is not No matches", () => {
  const scope = (query: string) => ({
    workspaceOf: () => "",
    sharedMatches: searchShared(invites, groups, matcherOf(query)).count,
  });

  expect(searchHome(home, "onboarding", scope("onboarding")).noMatches).toBe(false);
  expect(searchHome(home, "zebra", scope("zebra")).noMatches).toBe(true);
});
