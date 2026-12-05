import { describe, expect, test } from "bun:test";
import { Match } from "effect";
import { activeSessions } from "../../../routes/topBar.ts";
import { sessionOrder } from "../../../routes/selection.ts";
import { C1, C2, C3, HOSTS, LEAD_SESSION, MODELS } from "../preview/fixtures.ts";
import { NAVIGATOR, withNavigator } from "../preview/navigatorFixtures.ts";
import { lookupIn, setupLookupIn, sidebarItems, type SidebarItem } from "./leadGroups.ts";
import { groupTierOf, navigatorTierOf } from "./tiers.ts";
import type { ConstellationView } from "../source.ts";

const setups = setupLookupIn(HOSTS, MODELS);

const itemsFor = (state?: Parameters<typeof withNavigator>[0], view?: ConstellationView) => {
  const fixture = withNavigator(state);
  const entries = [...activeSessions(fixture.models.local)].sort(sessionOrder);

  return sidebarItems({
    hostKey: "local",
    entries,
    views: [view ?? fixture.view, C2, C3],
    lookup: lookupIn(HOSTS, fixture.models),
    setups,
  }).items;
};

/** Each top-level row: its kind and session id, the Lead under a Navigator after a slash. */
const sidebarRows = (items: ReadonlyArray<SidebarItem>) =>
  items.map(
    Match.type<SidebarItem>().pipe(
      Match.discriminatorsExhaustive("kind")({
        navigator: ({ group }) =>
          `navigator:${group.navigator.session.id}/${group.lead?.lead.session.id ?? "-"}`,
        lead: ({ group }) => `lead:${group.lead.session.id}`,
        session: ({ entry }) => `session:${entry.session.id}`,
      })
    )
  );

describe("a Navigator in the sidebar (ADR 0124)", () => {
  test("its row carries the Constellation and the Lead nests under it, leaving the list", () => {
    const items = itemsFor();
    const rows = sidebarRows(items);

    expect(rows).toContain(`navigator:${NAVIGATOR}/${LEAD_SESSION.sessionId}`);
    expect(rows).not.toContain(`lead:${LEAD_SESSION.sessionId}`);
    expect(rows).not.toContain(`session:${NAVIGATOR}`);

    const nav = items.find((i) => i.kind === "navigator");

    expect(nav?.kind === "navigator" ? nav.group.view.constellation.name : null).toBe(
      C1.constellation.name
    );
    // The Lead keeps its workers one level down.
    expect(nav?.kind === "navigator" ? nav.group.lead?.workers.length : null).toBeGreaterThan(0);
  });

  test("without a Navigator nothing changes", () => {
    const fixture = withNavigator();
    const entries = [...activeSessions(fixture.models.local)].sort(sessionOrder);

    const plain = sidebarItems({
      hostKey: "local",
      entries,
      views: [C1, C2, C3],
      lookup: lookupIn(HOSTS, fixture.models),
      setups,
    }).items;

    expect(sidebarRows(plain)).toContain(`lead:${LEAD_SESSION.sessionId}`);
    expect(sidebarRows(plain)).toContain(`session:${NAVIGATOR}`);
    expect(plain.some((i) => i.kind === "navigator")).toBe(false);
  });

  test("a completed Constellation's Navigator is a plain session again, its Lead back in the list", () => {
    const { view } = withNavigator();

    const rows = sidebarRows(
      itemsFor(undefined, { ...view, constellation: { ...view.constellation, state: "completed" } })
    );

    expect(rows).toContain(`session:${NAVIGATOR}`);
    expect(rows).toContain(`lead:${LEAD_SESSION.sessionId}`);
  });

  test("a Navigator's decision counts on its row, on top of what needs you under its Lead", () => {
    const count = (state: Parameters<typeof withNavigator>[0]) => {
      const nav = itemsFor(state).find((i) => i.kind === "navigator");

      return nav?.kind === "navigator" ? [nav.group.needsYou, nav.group.lead?.needsYou] : null;
    };

    expect(count("working")).toEqual([1, 1]);
    expect(count("needs-you")).toEqual([2, 1]);
  });

  test("its tier rolls up its Lead's: a Lead that needs you lifts a working Navigator", () => {
    const nav = itemsFor("idle").find((i) => i.kind === "navigator");

    if (nav?.kind !== "navigator" || nav.group.lead === null) throw new Error("nested");

    expect(groupTierOf(nav.group.lead)).toBe("needs-you");
    expect(navigatorTierOf(nav.group)).toBe("needs-you");
    expect(navigatorTierOf({ ...nav.group, needsYou: 0, lead: null })).toBe("idle");
  });
});
