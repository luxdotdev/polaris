import { describe, expect, test } from "bun:test";
import {
  type ConnectionState,
  ConstellationId,
  type HostStreamItem,
  RequestId,
  SessionId,
} from "@polaris/protocol";
import { applyHostItem, emptyHostFeed } from "../feed/fold.ts";
import { hostSlice } from "../../live/content.ts";
import {
  commandApproval,
  constellation,
  DomainEvent,
  event,
  minutesAgo,
  question,
  session,
  snapshot,
  summary,
  synchronized,
  workspace,
} from "../fixtures.testing.ts";
import { forEveryCombination } from "@polaris/view-state/testing";
import {
  buildHome,
  emptyOf,
  refusalOf,
  unreachableOf,
  type HomeHost,
  type HomeRow,
  RECENT_LIMIT,
  whereLine,
} from "./home.ts";

const host = (
  name: string,
  items: ReadonlyArray<HostStreamItem> | null,
  connection: ConnectionState = "connected"
): HomeHost => ({
  hostId: name,
  name,
  connection,
  followed:
    items === null
      ? { state: emptyHostFeed, seen: false, error: null }
      : { state: items.reduce(applyHostItem, emptyHostFeed), seen: true, error: null },
});

const refused = (name: string): HomeHost => ({
  ...host(name, null),
  followed: { state: emptyHostFeed, seen: false, error: "PermissionDenied: not granted" },
});

const REACH = [
  ...(["connected", "reconnecting", "offline", "needs-attention"] as const).flatMap((connection) =>
    [false, true].flatMap((seen) => [false, true].map((refused) => ({ connection, seen, refused })))
  ),
];

const keys = (rows: ReadonlyArray<HomeRow>) => rows.map((row) => row.key.split("/").at(-1));

const studio = host("Vega Studio", [
  snapshot({
    workspaces: [workspace("w1", "polaris"), workspace("w2", "nj-homes")],
    sessions: [
      summary(session({ id: "spike", state: "needs-you", updatedAt: minutesAgo(1) }), [
        commandApproval("spike", "r1", "cargo build --release", minutesAgo(42)),
      ]),
      summary(session({ id: "form", state: "needs-you", workspaceId: "w2" }), [
        question("form", "r2", "Monthly or annually?", ["Annual", "Monthly"]),
      ]),
      summary(session({ id: "planning", state: "working", updatedAt: minutesAgo(1) })),
      summary(session({ id: "lead", state: "working", updatedAt: minutesAgo(0) })),
      summary(session({ id: "relay", state: "working", updatedAt: minutesAgo(4) })),
      summary(session({ id: "proto", state: "idle", updatedAt: minutesAgo(180) })),
      summary(session({ id: "old", state: "archived" })),
    ],
    constellations: [constellation("overhaul", "lead")],
  }),
  synchronized(),
]);

describe("sections", () => {
  const home = buildHome([studio], null);

  test("needs you holds every pending approval and question, oldest first", () => {
    expect(keys(home.sections.needsYou)).toEqual(["spike", "form"]);
    expect(home.sections.needsYou[0]?.approval?.id).toBe(RequestId.make("r1"));
  });

  test("a constellation is one working row in place of its lead, newest first", () => {
    expect(keys(home.sections.working)).toEqual(["overhaul", "planning", "relay"]);
  });

  test("recent has the rest without archived agent sessions", () => {
    expect(keys(home.sections.recent)).toEqual(["proto"]);
  });

  test("the summary counts needs you and working apart", () => {
    expect([home.needsYou, home.working]).toEqual([2, 3]);
  });

  test(`recent keeps the newest ${RECENT_LIMIT}`, () => {
    const many = host("Pi", [
      snapshot({
        sessions: Array.from({ length: RECENT_LIMIT + 5 }, (_, n) =>
          summary(session({ id: `s${n}`, updatedAt: minutesAgo(n) }))
        ),
      }),
    ]);

    const recent = buildHome([many], null).sections.recent;

    expect(recent).toHaveLength(RECENT_LIMIT);
    expect(keys(recent)[0]).toBe("s0");
  });
});

describe("workspaces", () => {
  test("a chip narrows every section to that workspace", () => {
    const home = buildHome([studio], "nj-homes");

    expect(keys(home.sections.needsYou)).toEqual(["form"]);
    expect(home.sections.working).toEqual([]);
  });

  test("a chip says its folder is missing only when no Host can find it", () => {
    const home = buildHome(
      [
        host("studio", [
          snapshot({ workspaces: [workspace("w1", "gone", true), workspace("w2", "moved", true)] }),
        ]),
        host("rpi", [
          snapshot({ workspaces: [workspace("w3", "moved"), workspace("w4", "here")] }),
        ]),
      ],
      null
    );

    expect(home.chips.filter((chip) => chip.missing).map((chip) => chip.label)).toEqual(["gone"]);
  });

  test("chips list every workspace once across Hosts, whichever was active last", () => {
    const names = Array.from({ length: 12 }, (_, n) => `ws-${String(n).padStart(2, "0")}`);

    const a = host("A", [
      snapshot({ workspaces: names.slice(0, 8).map((name) => workspace(name)) }),
    ]);

    const b = host("B", [
      snapshot({
        workspaces: names.slice(6).map((name) => workspace(name)),
        sessions: [summary(session({ id: "x", workspaceId: "ws-11" }))],
      }),
    ]);

    const home = buildHome([a, b], null);

    expect(home.workspaceCount).toBe(12);
    expect(home.chips.map((chip) => chip.label).slice(0, 3)).toEqual([
      "All workspaces",
      "ws-00",
      "ws-01",
    ]);
  });

  test("chips follow the user's order on each Host; one not pinned shows only with sessions (ENG-1755)", () => {
    const a = host("A", [
      snapshot({
        workspaces: [
          workspace("new"),
          workspace("third", "third", false, { position: 2 }),
          workspace("idle", "idle", false, { position: 1, hidden: true }),
          workspace("busy", "busy", false, { position: 0, hidden: true }),
        ],
        sessions: [summary(session({ id: "x", workspaceId: "busy" }))],
      }),
    ]);

    const b = host("B", [
      snapshot({
        workspaces: [
          workspace("third", "third", false, { position: 0 }),
          workspace("last", "last", false, { position: 1 }),
        ],
      }),
    ]);

    expect(buildHome([a, b], null).chips.map((chip) => chip.label)).toEqual([
      "All workspaces",
      "busy",
      "third",
      "new",
      "last",
    ]);
  });
});

describe("Hosts that aren't connected", () => {
  test.each([
    [["connected", "reconnecting"], "B reconnecting"],
    [["offline", "connected"], "A offline"],
    [["offline", "offline"], "All hosts offline"],
    [["reconnecting", "reconnecting"], "All hosts reconnecting"],
    [["offline", "reconnecting", "connected"], "2 hosts not connected"],
    [["connected", "connected"], null],
  ] as const)("%p reads %p", (states, line) => {
    const hosts = states.map((state, n) => host(String.fromCharCode(65 + n), [snapshot()], state));

    expect(buildHome(hosts, null).attention).toBe(line);
  });

  test("their rows stay, as last seen, and can't be acted on", () => {
    const away = { ...studio, connection: "reconnecting" as const };
    const row = buildHome([away], null).sections.needsYou[0];

    expect(row?.stale).toBe(true);
    expect(row?.approval?.id).toBe(RequestId.make("r1"));
  });
});

describe("a Host named by its tailnet hostname", () => {
  const tailnet = (connection: ConnectionState) => ({
    ...studio,
    name: "ada-vega-studio.tail0000.ts.net",
    connection,
  });

  test("rows and the summary name it by its first label, so the line keeps its other parts", () => {
    const home = buildHome([tailnet("reconnecting")], null);
    const row = home.sections.needsYou[0];

    expect(row === undefined ? null : whereLine(row)).toBe(
      "Claude Code · ada-vega-studio · polaris"
    );
    expect(home.attention).toBe("ada-vega-studio reconnecting");
  });

  test("an IP address stays whole", () => {
    const home = buildHome([{ ...tailnet("offline"), name: "192.168.100.254" }], null);

    expect(home.attention).toBe("192.168.100.254 offline");
  });
});

describe("empty", () => {
  test.each([
    ["no Host", [], null, "no-hosts"],
    ["Hosts never reached", [host("A", null, "offline")], null, "unreachable"],
    ["a Host connected, its snapshot on the way", [host("A", null)], null, "loading"],
    [
      "a Host with no agent sessions",
      [host("A", [snapshot(), synchronized()])],
      null,
      "no-sessions",
    ],
    ["a workspace with none", [studio], "dcai", "filtered"],
    ["agent sessions to show", [studio], null, null],
    ["a Host that refused its feed", [refused("A")], null, "refused"],
    [
      "one Host read with none, another's snapshot on the way",
      [host("A", [snapshot(), synchronized()]), host("B", null)],
      null,
      "loading",
    ],
    [
      "one Host read with none, another refused",
      [host("A", [snapshot(), synchronized()]), refused("B")],
      null,
      "refused",
    ],
  ] as const)("%s", (_, hosts, filter, empty) => {
    expect(buildHome(hosts, filter).empty).toBe(empty);
  });

  test("Home waits only on a Host that can still answer, and never says none while one might", () => {
    forEveryCombination(
      {
        a: REACH,
        b: [...REACH, "absent"],
        listed: [0, 1],
        shown: [0, 1],
      },
      ({ a, b, listed, shown }) => {
        const reach = b === "absent" ? [a] : [a, b];

        if (shown > listed) return;
        const empty = emptyOf(reach, listed, shown);
        const waiting = reach.some((r) => r.connection === "connected" && !r.seen && !r.refused);
        const refusing = reach.some((r) => r.connection === "connected" && r.refused);

        if (empty === "loading") expect(waiting).toBe(true);

        if (empty === "refused") expect(refusing && !waiting).toBe(true);

        if (empty === "no-sessions") {
          expect(waiting || refusing).toBe(false);
          expect(reach.some((r) => r.seen)).toBe(true);
        }

        if (shown === 0 && listed === 0 && waiting) expect(empty).toBe("loading");

        if (shown === 0 && listed === 0 && !waiting && refusing) expect(empty).toBe("refused");
      }
    );
  });
});

describe("a refused feed", () => {
  test("says the Daemon's words, naming its Host only when there are several", () => {
    expect(refusalOf([host("A", null), refused("B")])).toBe("B: PermissionDenied: not granted");
    expect(refusalOf([refused("B")])).toBe("PermissionDenied: not granted");
    expect(refusalOf([host("A", null)])).toBeNull();
  });
});

describe("can't reach your hosts", () => {
  const away = (name: string, failure: string | null, connection: ConnectionState = "offline") => ({
    ...host(name, null, connection),
    failure,
  });

  test("shows the host's own failure line, named by its host only among several", () => {
    expect(unreachableOf([away("attic-rpi", "the relay closed the socket (1006)")]).failure).toBe(
      "the relay closed the socket (1006)"
    );
    expect(
      unreachableOf([away("vega-studio", null), away("attic-rpi", "ssh: connection refused")])
        .failure
    ).toBe("attic-rpi: ssh: connection refused");
    expect(unreachableOf([away("attic-rpi", "")]).failure).toBeNull();
  });

  test("says Reconnecting only while a host is still being tried", () => {
    expect(unreachableOf([away("a", null, "offline"), away("b", null, "needs-attention")])).toEqual(
      { failure: null, reconnecting: false }
    );
    expect(
      unreachableOf([away("a", null, "offline"), away("b", null, "reconnecting")]).reconnecting
    ).toBe(true);
  });
});

describe("constellation workers", () => {
  const worker = (input: Parameters<typeof session>[0]) =>
    session({ ...input, worker: { constellationId: ConstellationId.make("c1") } });

  const home = buildHome(
    [
      host("Vega Studio", [
        snapshot({
          sessions: [
            summary(session({ id: "lead", state: "working" })),
            summary(worker({ id: "LA1", state: "working" })),
            summary(worker({ id: "V", state: "dormant" })),
            summary(worker({ id: "L1", state: "needs-you" }), [
              commandApproval("L1", "r1", "bun test", minutesAgo(2)),
            ]),
          ],
          constellations: [constellation("eng-558", "lead")],
        }),
        synchronized(),
      ]),
    ],
    null
  );

  test("a worker is reached through its lead's row, not listed apart", () => {
    expect([keys(home.sections.working), keys(home.sections.recent)]).toEqual([["eng-558"], []]);
  });

  test("a worker that needs you is still in needs you, counted there and not as working", () => {
    expect([keys(home.sections.needsYou), home.needsYou, home.working]).toEqual([["L1"], 1, 1]);
  });
});

describe("a navigator (ADR 0124)", () => {
  const navigated = (state: "running" | "completed", navigatorState: "idle" | "needs-you") =>
    buildHome(
      [
        host("Vega Studio", [
          snapshot({
            sessions: [
              summary(session({ id: "lead", state: "working", updatedAt: minutesAgo(5) })),
              summary(
                session({ id: "nav", state: navigatorState, updatedAt: minutesAgo(1) }),
                navigatorState === "needs-you"
                  ? [question("nav", "d1", "Ship it?", ["Ship", "Wait"])]
                  : []
              ),
              summary(session({ id: "solo", state: "working", updatedAt: minutesAgo(3) })),
            ],
            constellations: [constellation("eng-1166", "lead", "w1", state, "nav")],
          }),
          synchronized(),
        ]),
      ],
      null
    );

  test("the lead's constellation nests under its navigator: one row, not two", () => {
    const home = navigated("running", "idle");
    const [row] = home.sections.working;

    expect([keys(home.sections.working), keys(home.sections.recent)]).toEqual([
      ["eng-1166", "solo"],
      [],
    ]);
    expect(row?.kind === "constellation" ? String(row.navigator?.session.id) : null).toBe("nav");
  });

  test("the row is as recent as its navigator, not only its lead", () => {
    const [row] = navigated("running", "idle").sections.working;

    expect(row?.since).toBe(Date.parse(minutesAgo(1)));
  });

  test("a navigator's decision is still in needs you", () => {
    const home = navigated("running", "needs-you");

    expect([keys(home.sections.needsYou), home.needsYou]).toEqual([["nav"], 1]);
  });

  test("once the constellation completes, the navigator is a plain row again", () => {
    const home = navigated("completed", "idle");
    const constellationRow = home.sections.recent.find((row) => row.kind === "constellation");

    expect(keys(home.sections.recent)).toEqual(["nav", "eng-1166"]);
    expect(
      constellationRow?.kind === "constellation" ? constellationRow.navigator : "absent"
    ).toBeNull();
  });

  test("a navigator this host doesn't list leaves the constellation row as it was", () => {
    const home = buildHome(
      [
        host("Vega Studio", [
          snapshot({
            sessions: [summary(session({ id: "lead", state: "working" }))],
            constellations: [constellation("eng-1166", "lead", "w1", "running", "elsewhere")],
          }),
          synchronized(),
        ]),
      ],
      null
    );

    const [row] = home.sections.working;

    expect(row?.kind === "constellation" ? row.navigator : "absent").toBeNull();
  });
});

test("Home and Live Activity hide only the navigated Lead's questions; release restores the badge", () => {
  const lead = session({ id: "lead", state: "needs-you" });
  const q = question("lead", "q", "Which base?", ["main"]);
  const approval = commandApproval("lead", "a", "bun test", minutesAgo(1));
  const graph = constellation("launch", "lead", "w1", "running", "nav");
  const initial = snapshot({ sessions: [summary(lead, [q])], constellations: [graph] });
  const withApproval = event(2, DomainEvent.cases.ApprovalRequested.make({ request: approval }));

  const released = event(
    2,
    DomainEvent.cases.NavigatorReleased.make({
      constellationId: graph.id,
      sessionId: SessionId.make("nav"),
      revision: 2,
      reason: "canceled",
    })
  );

  const observe = (items: ReadonlyArray<HostStreamItem>) => {
    const followed = host("Studio", items);
    const home = buildHome([followed], null);

    const live = hostSlice({
      hostId: "h",
      hostAddress: "relay",
      name: "Studio",
      feed: followed.followed.state,
    });

    return [
      home.sections.needsYou[0]?.approval?.id ?? null,
      home.needsYou,
      live.need?.requestId ?? null,
    ];
  };

  expect(observe([initial])).toEqual([null, 0, null]);
  expect(observe([initial, withApproval])).toEqual(["a", 1, "a"]);
  expect(observe([initial, released])).toEqual(["q", 1, "q"]);
  const [row] = buildHome([host("Studio", [initial])], null).sections.working;

  expect(row?.kind === "constellation" ? row.lead?.state : null).toBe("needs-you");
});
