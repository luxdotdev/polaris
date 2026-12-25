import { describe, expect, test } from "bun:test";
import { Predicate } from "effect";
import {
  type BrowserBounds,
  type BrowserTabEvent,
  type BrowserTabId,
  BrowserTabOpener,
} from "../../shared/browserContract.ts";
import { BrowserRefused } from "./registry.ts";
import { fakeScreen, sid, wid } from "./screen.testing.ts";
import { type KeptSession, MAX_TABS } from "./tabs.ts";

const USER = BrowserTabOpener.cases.User.make({});

const AGENT = BrowserTabOpener.cases.Agent.make({});

const AT: BrowserBounds = { x: 10, y: 20, width: 400, height: 300 };

/** The sessions the fake Host knows, and their Workspaces. */
const ON_HOST = new Map([
  [sid("s1"), wid("w1")],
  [sid("s2"), wid("w1")],
  [sid("s-agent"), wid("w-agent")],
]);

const setup = (kept: ReadonlyArray<KeptSession> = []) => {
  const claims: Array<string> = [];
  const log: Array<string> = [];
  let saved: ReadonlyArray<KeptSession> = kept;

  const screen = fakeScreen({
    kept,
    save: (sessions) => {
      saved = sessions;
    },
    onCreate: (url, place) => log.push(`create ${url} in ${place.hostKey}/${place.workspaceId}`),
    onPick: (tabId) => log.push(`pick ${tabId}`),
    hosting: {
      claim: (host, session) => claims.push(`claim ${host}/${session}`),
      release: (host, session) => claims.push(`release ${host}/${session}`),
    },
    workspaceOf: async (host, session) => (host === "mac" ? (ON_HOST.get(session) ?? null) : null),
  });

  const fake = {
    log,
    live: screen.views,
    onScreen: () => screen.drawn(screen.main)[0] ?? null,
  };

  return { registry: screen.registry, screen, fake, claims, saved: () => saved };
};

/** The refusal's message, or null when `attempt` didn't fail with one. */
const refusal = (attempt: Promise<unknown>) =>
  attempt.then(
    () => null,
    (cause: unknown) => (cause instanceof BrowserRefused ? cause.message : null)
  );

/** Whether `attempt` failed with a refusal. */
const refused = (attempt: Promise<unknown>) =>
  attempt.then(
    () => false,
    (cause: unknown) => cause instanceof BrowserRefused
  );

const open = (r: ReturnType<typeof setup>["registry"], url: string, sessionId = "s1") =>
  r.openTab({
    hostKey: "mac",
    sessionId: sid(sessionId),
    workspaceId: wid("w1"),
    url,
    openedBy: USER,
  });

describe("tab lists", () => {
  test("closing the active tab activates its right neighbour, else its left", async () => {
    const { registry } = setup();
    const a = await open(registry, "localhost:3000");
    const b = await open(registry, "localhost:3001");
    const c = await open(registry, "localhost:3002");

    registry.activateTab("mac", sid("s1"), b.tabId);
    registry.closeTab("mac", sid("s1"), b.tabId);
    expect(registry.sessionTabs("mac", sid("s1")).activeTabId).toBe(c.tabId);

    registry.closeTab("mac", sid("s1"), c.tabId);
    expect(registry.sessionTabs("mac", sid("s1")).activeTabId).toBe(a.tabId);

    registry.closeTab("mac", sid("s1"), a.tabId);
    expect(registry.sessionTabs("mac", sid("s1"))).toEqual({ tabs: [], activeTabId: null });
  });

  test("a tab of another session is refused, as is a URL no tab may load", async () => {
    const { registry } = setup();
    const mine = await open(registry, "localhost:3000", "s1");

    await open(registry, "localhost:4000", "s2");
    expect(() => registry.closeTab("mac", sid("s2"), mine.tabId)).toThrow(BrowserRefused);
    expect(() => registry.activateTab("laptop", sid("s1"), mine.tabId)).toThrow(BrowserRefused);
    // A pick reads the page and captures it: never in another session's tab.
    expect(() => registry.pick("mac", sid("s2"), mine.tabId)).toThrow(BrowserRefused);
    expect(registry.sessionTabs("mac", sid("s1")).tabs).toHaveLength(1);

    expect(await refused(open(registry, "file:///etc/passwd"))).toBe(true);
    expect(await refused(open(registry, "javascript:alert(1)"))).toBe(true);
  });

  test("a session stops opening tabs at the cap, so popups can't open views without end", async () => {
    const { registry, fake } = setup();

    for (let n = 0; n < MAX_TABS; n++) await open(registry, `localhost:${3000 + n}`);

    expect(await refused(open(registry, "localhost:9999"))).toBe(true);
    expect(fake.live.size).toBe(MAX_TABS);
  });

  test("a first tab gets the partition its Host names, whatever Workspace the renderer says", async () => {
    const { registry, fake } = setup();

    const elsewhere = registry.openTab({
      hostKey: "mac",
      sessionId: sid("s1"),
      workspaceId: wid("w2"),
      url: "localhost:3000",
      openedBy: USER,
    });

    expect(await refused(elsewhere)).toBe(true);

    const ghost = registry.openTab({
      hostKey: "mac",
      sessionId: sid("ghost"),
      workspaceId: wid("w1"),
      url: "localhost:3000",
      openedBy: USER,
    });

    expect(await refused(ghost)).toBe(true);
    expect(fake.log).toEqual([]);
    expect(registry.sessionTabs("mac", sid("s1")).tabs).toEqual([]);
  });

  // The workspace check comes after the URL's and before the tab limit.
  test.each([
    ["a tab it may open", 0, "localhost:3000", "This session's browser is in another workspace"],
    [
      "a full session",
      MAX_TABS,
      "localhost:3000",
      "This session's browser is in another workspace",
    ],
    ["a URL no tab may open", 0, "javascript:alert(1)", "A tab can't open javascript:alert(1)"],
  ])("a session's Browser stays in its first workspace: %s", async (_, tabs, url, reason) => {
    const { registry } = setup();

    await open(registry, "localhost:2999");

    for (let n = 1; n < tabs; n++) await open(registry, `localhost:${3000 + n}`);

    const moved = registry.openTab({
      hostKey: "mac",
      sessionId: sid("s1"),
      workspaceId: wid("elsewhere"),
      url,
      openedBy: USER,
    });

    expect(await refusal(moved)).toBe(reason);
  });

  test("an agent's tab finds its session's workspace on the Host and loads at once", async () => {
    const { registry, fake } = setup();
    const events: Array<BrowserTabEvent> = [];

    registry.subscribe("mac", sid("s-agent"), (e) => events.push(e));

    const tab = await registry.openTab({
      hostKey: "mac",
      sessionId: sid("s-agent"),
      url: "localhost:5173",
      openedBy: AGENT,
    });

    expect(fake.log).toEqual(["create http://localhost:5173/ in mac/w-agent"]);
    expect(events.map((e) => e._tag)).toEqual(["Snapshot", "Opened"]);
    expect(events[1]).toMatchObject({
      byAgent: true,
      tab: { tabId: tab.tabId, hostAddress: true },
    });

    const ghost = registry.openTab({
      hostKey: "mac",
      sessionId: sid("ghost"),
      url: "a.com",
      openedBy: AGENT,
    });

    expect(await refused(ghost)).toBe(true);
  });
});

describe("showing and claiming", () => {
  test("showing claims once, resizes don't reclaim, switching sessions releases the last", async () => {
    const { registry, claims, fake } = setup();
    const tab = await open(registry, "localhost:3000", "s1");

    await open(registry, "localhost:4000", "s2");
    registry.show("mac", sid("s1"), AT);
    registry.show("mac", sid("s1"), { ...AT, width: 500 });
    expect(fake.onScreen()).toBe(tab.tabId);

    registry.show("mac", sid("s1"), { ...AT, width: 0 });
    expect(fake.onScreen()).toBeNull();

    registry.show("mac", sid("s2"), AT);
    registry.hide("mac", sid("s2"));
    registry.hide("mac", sid("s2"));
    expect(claims).toEqual(["claim mac/s1", "release mac/s1", "claim mac/s2", "release mac/s2"]);
    expect(fake.onScreen()).toBeNull();
  });
});

describe("an agent driving a tab", () => {
  const drivingOf = (r: ReturnType<typeof setup>["registry"], tabId: BrowserTabId) =>
    r.sessionTabs("mac", sid("s1")).tabs.find((t) => t.tabId === tabId)?.agentDriving;

  test("a commanded tab is driven only while its session's Turn runs; the Turn's end frees it", async () => {
    const { registry } = setup();
    const tab = await open(registry, "localhost:3000", "s1");
    const other = await open(registry, "localhost:4000", "s2");
    const events: Array<BrowserTabEvent> = [];

    registry.subscribe("mac", sid("s1"), (e) => events.push(e));

    // Between Turns an agent-browser still attached sends nothing that drives the tab.
    registry.setAgentDriving(tab.tabId, true);
    expect(drivingOf(registry, tab.tabId)).toBe(false);

    registry.setWorking([
      { hostKey: "mac", sessionId: sid("s1") },
      { hostKey: "mac", sessionId: sid("s2") },
    ]);
    registry.setAgentDriving(tab.tabId, true);
    registry.setAgentDriving(other.tabId, true);
    expect(drivingOf(registry, tab.tabId)).toBe(true);

    // s1's Turn ends; s2's goes on.
    registry.setWorking([{ hostKey: "mac", sessionId: sid("s2") }]);
    expect(drivingOf(registry, tab.tabId)).toBe(false);
    expect(
      registry.sessionTabs("mac", sid("s2")).tabs.find((t) => t.tabId === other.tabId)?.agentDriving
    ).toBe(true);
    expect(
      events.flatMap((e) => (Predicate.isTagged(e, "Changed") ? [e.agentDriving] : []))
    ).toEqual([true, false]);
  });
});

describe("kept across restarts", () => {
  test("tabs come back in order with the active one, under fresh ids, loading only when shown", async () => {
    const first = setup();

    await open(first.registry, "localhost:3000");
    const b = await open(first.registry, "example.com");

    await open(first.registry, "localhost:3002");
    first.registry.activateTab("mac", sid("s1"), b.tabId);

    const second = setup(first.saved());
    const { tabs, activeTabId } = second.registry.sessionTabs("mac", sid("s1"));

    expect(tabs.map((t) => t.url)).toEqual([
      "http://localhost:3000/",
      "https://example.com/",
      "http://localhost:3002/",
    ]);
    expect(activeTabId).toBe(tabs[1]?.tabId ?? null);
    expect(second.fake.live.size).toBe(0);

    second.registry.show("mac", sid("s1"), AT);
    expect(second.fake.log).toEqual(["create https://example.com/ in mac/w1"]);
  });

  test("an archived session's tabs close and are not kept", async () => {
    const { registry, fake, saved, claims } = setup();

    await open(registry, "localhost:3000", "s1");
    await open(registry, "localhost:4000", "s2");
    registry.show("mac", sid("s1"), AT);
    registry.forget("mac", [sid("s1")]);

    expect(registry.sessionTabs("mac", sid("s1")).tabs).toEqual([]);
    expect(saved().map((s) => s.sessionId)).toEqual([sid("s2")]);
    expect(fake.live.size).toBe(1);
    expect(fake.onScreen()).toBeNull();
    expect(claims.at(-1)).toBe("release mac/s1");
  });

  test("a session kept with more tabs than the cap comes back with the cap", () => {
    const many = Array.from({ length: MAX_TABS + 6 }, (_, n) => ({
      url: `http://localhost:${3000 + n}/`,
      title: null,
      openedBy: USER,
    }));

    const { registry } = setup([
      { hostKey: "mac", sessionId: sid("s1"), workspaceId: wid("w1"), tabs: many, active: 0 },
    ]);

    expect(registry.sessionTabs("mac", sid("s1")).tabs).toHaveLength(MAX_TABS);
  });

  test("forgetting reaches sessions only kept on disk", async () => {
    const first = setup();

    await open(first.registry, "localhost:3000", "s1");

    const second = setup(first.saved());

    second.registry.forget("mac", [sid("s1")]);
    expect(second.saved()).toEqual([]);
  });
});
