import { describe, expect, test } from "bun:test";
import { ApprovalRequest, ContextUsage, RequestId, TurnId } from "@polaris/protocol";
import { NAVIGATOR, withNavigator } from "../../sessions/preview/navigatorFixtures.ts";
import type { HostModel } from "../../../store/hostModel.ts";
import { asPlain } from "../../../store/plain.ts";
import { C1, C2, HOSTS, MODELS, withSetupFailure } from "../../sessions/preview/fixtures.ts";
import { buildConstellationInbox, withConstellations } from "./constellation.ts";
import { request } from "./inbox.testing.ts";
import { buildInbox, inboxKey } from "./inbox.ts";

const views = { local: [C1, C2] };

const inbox = buildConstellationInbox({ hosts: HOSTS, models: MODELS, views });

const kinds = (key: string) =>
  inbox.groups
    .find((g) => g.view.constellation.id === key)
    ?.items.map((i) => [`${i.taskId}`, i.kind]);

describe("buildConstellationInbox", () => {
  test("the spec's order: a worker's approval, a question, a silent end, context", () => {
    expect(kinds("c2")).toEqual([
      ["L2", "worker-approval"],
      ["L1", "worker-context"],
    ]);
    expect(kinds("c1")).toEqual([
      ["B1", "question"],
      ["B5", "unclaimed"],
    ]);
  });

  test("the Lead's own approval comes after a question and before a silent end", () => {
    const local = MODELS.local;
    const lead = local?.sessions.get("lead-c1");

    if (local === undefined || lead === undefined) throw new Error("the fixture lists lead-c1");

    const asking = {
      ...lead,
      pendingApprovals: [request("r1", "lead-c1", "2026-10-01T12:00:00Z")],
    };

    const models = {
      local: { ...local, sessions: new Map([...local.sessions, ["lead-c1", asking]]) },
    };

    const c1 = buildConstellationInbox({ hosts: HOSTS, models, views }).groups.find(
      (g) => g.view.constellation.id === "c1"
    );

    expect(c1?.items.map((i) => i.kind)).toEqual(["question", "lead", "unclaimed"]);
  });

  test.each([
    ["navigator", ["B5 unclaimed"]],
    ["user", ["B1 question", "B5 unclaimed"]],
  ] as const)("a question routed to the %s: Needs You shows %j", (routedTo, shown) => {
    const routed = {
      ...C1,
      constellation: {
        ...C1.constellation,
        openQuestions: C1.constellation.openQuestions.map((q) => ({
          attemptId: q.attemptId,
          question: q.question,
          askedAt: q.askedAt,
          routedTo,
        })),
      },
    };

    const result = buildConstellationInbox({
      hosts: HOSTS,
      models: MODELS,
      views: { local: [routed] },
    });

    expect(result.groups[0]?.items.map((i) => `${i.taskId} ${i.kind}`)).toEqual([...shown]);
  });

  test("groups go by their most urgent item", () => {
    expect(inbox.groups.map((g) => g.view.constellation.name)).toEqual([
      "Bench leases",
      "Constellations v1",
    ]);
  });

  test("the sessions shown here leave the plain inbox", () => {
    expect(inbox.sessions.has(inboxKey("local", "l2"))).toBe(true);
    expect(inbox.sessions.has(inboxKey("local", "glossary"))).toBe(false);
  });

  test("a paused Constellation's Claims wait on the user; a stale worker joins", () => {
    const paused = {
      ...C1,
      constellation: { ...C1.constellation, state: "paused" as const },
      projections: C1.projections.map((p) => (p.taskId === "B2" ? { ...p, stale: true } : p)),
    };

    const result = buildConstellationInbox({
      hosts: HOSTS,
      models: MODELS,
      views: { local: [paused] },
    });

    expect(result.groups[0]?.items.map((i) => [`${i.taskId}`, i.kind])).toEqual([
      ["B1", "question"],
      ["B4", "claim"],
      ["B1", "claim"],
      ["B5", "unclaimed"],
      ["B2", "stale"],
    ]);
  });

  test("a Claim the Lead hands up reaches the user while the Constellation runs", () => {
    const handed = {
      ...C1,
      constellation: {
        ...C1.constellation,
        attempts: C1.constellation.attempts.map((a) =>
          a.taskId === "B4" ? { ...asPlain(a), handedUpAt: "2026-10-01T10:00:00.000Z" } : a
        ),
      },
    };

    const result = buildConstellationInbox({
      hosts: HOSTS,
      models: MODELS,
      views: { local: [handed] },
    });

    expect(result.groups[0]?.items.map((i) => [`${i.taskId}`, i.kind])).toEqual([
      ["B1", "question"],
      ["B4", "claim"],
      ["B5", "unclaimed"],
    ]);
  });

  test.each([0.85, 0.9, 1])("lead context at %s does not add attention", (share) => {
    const local = MODELS.local;
    const lead = local?.sessions.get("lead-c1");

    if (local === undefined || lead === undefined) throw new Error("the lead is in the fixtures");

    const full: HostModel = {
      ...local,
      sessions: new Map([
        ...local.sessions,
        [
          "lead-c1",
          {
            ...lead,
            session: {
              ...lead.session,
              contextUsage: new ContextUsage({
                usedTokens: share * 400_000,
                windowTokens: 400_000,
              }),
            },
          },
        ],
      ]),
    };

    const models = { ...MODELS, local: full };
    const items = buildConstellationInbox({ hosts: HOSTS, models, views: { local: [C1] } });

    expect(items.groups[0]?.items.map((item) => item.kind)).toEqual(["question", "unclaimed"]);

    const quiet = {
      ...C1,
      constellation: { ...C1.constellation, openQuestions: [], attempts: [] },
      projections: [],
    };

    const quietInbox = buildConstellationInbox({ hosts: HOSTS, models, views: { local: [quiet] } });

    expect(quietInbox.groups).toEqual([]);
    const plain = buildInbox({ hosts: HOSTS, models, now: Date.now(), answeredHere: new Set() });

    expect(withConstellations(plain, quietInbox).count).toBe(plain.count);

    const done = { ...C1, constellation: { ...C1.constellation, state: "completed" as const } };

    expect(
      buildConstellationInbox({ hosts: HOSTS, models, views: { local: [done] } }).groups
    ).toEqual([]);
  });
});

test("a failed worktree setup on another Host joins its Lead's group, after a silent end", () => {
  const { models, view } = withSetupFailure();

  const result = buildConstellationInbox({ hosts: HOSTS, models, views: { local: [view] } });
  const items = result.groups[0]?.items ?? [];

  expect(items.map((i) => [`${i.taskId}`, i.kind])).toEqual([
    ["B1", "question"],
    ["B5", "unclaimed"],
    ["B6", "setup"],
  ]);
  expect(items.at(-1)?.setup?.remoteHost).toBe("devbox");
  expect(result.sessions.has(inboxKey("devbox", "b6"))).toBe(true);

  // The run isn't in this graph: nothing joins.
  expect(
    buildConstellationInbox({ hosts: HOSTS, models, views: { local: [C1] } }).groups[0]?.items.map(
      (i) => i.kind
    )
  ).toEqual(["question", "unclaimed"]);
});

test("the count covers Constellation items once, beside sessions that need you", () => {
  const plain = buildInbox({
    hosts: HOSTS,
    models: MODELS,
    now: Date.now(),
    answeredHere: new Set(),
  });

  // L2 needs you as a session already; L1's context, B1's question and B5's silent end add three.
  expect(plain.count).toBe(1);
  expect(withConstellations(plain, inbox).count).toBe(4);
  expect(withConstellations(plain, inbox).waiting.length).toBe(plain.waiting.length);
});

test("a blocked worker waits on work or the Lead, not on you: no item, even nudged", () => {
  const graph = asPlain(C1.constellation);
  const nudgedAt = new Date(Date.now() - 600_000).toISOString();

  const nudged = {
    projections: C1.projections,
    constellation: {
      ...graph,
      attempts: graph.attempts.map((a) =>
        a.state === "blocked" ? { ...asPlain(a), nudgedAt } : a
      ),
    },
  };

  const blocked = buildConstellationInbox({
    hosts: HOSTS,
    models: MODELS,
    views: { local: [nudged] },
  });

  const ids = blocked.groups.flatMap((g) => g.items.map((i) => `${i.taskId}`));

  expect(ids).not.toContain("F2");
  expect(ids).not.toContain("F3");
  expect(ids).toEqual(["B1", "B5"]);
});

describe("a Navigator's decision (ADR 0124)", () => {
  const build = (state: Parameters<typeof withNavigator>[0]) => {
    const fixture = withNavigator(state);

    return buildConstellationInbox({ hosts: HOSTS, models: fixture.models, views: fixture.views });
  };

  const c1 = (result: ReturnType<typeof build>) =>
    result.groups.find((g) => g.view.constellation.id === C1.constellation.id);

  test("surfaces in its Constellation's group, ahead of the workers' questions, and leaves the plain inbox", () => {
    const result = build("needs-you");

    expect(c1(result)?.items.map((i) => [`${i.taskId}`, i.kind])).toEqual([
      ["null", "navigator"],
      ["B1", "question"],
      ["B5", "unclaimed"],
    ]);
    expect(c1(result)?.navigator?.session.id).toBe(NAVIGATOR);
    expect(result.sessions.has(inboxKey("local", NAVIGATOR))).toBe(true);
  });

  test("a Navigator at work adds nothing", () => {
    const result = build("working");

    expect(c1(result)?.items.some((i) => i.kind === "navigator")).toBe(false);
    expect(result.sessions.has(inboxKey("local", NAVIGATOR))).toBe(false);
  });

  test("its own approval rides on its item, so the card can answer it", () => {
    const fixture = withNavigator("working");
    const local = fixture.models.local;

    const asking = {
      ...fixture.navigator,
      pendingApprovals: [
        new ApprovalRequest({
          id: RequestId.make("n1"),
          sessionId: NAVIGATOR,
          turnId: TurnId.make("navigator-t1"),
          kind: "command",
          title: "Run bun test",
          detail: null,
          options: [],
          openedAt: new Date().toISOString(),
        }),
      ],
    };

    const models = {
      ...fixture.models,
      local: { ...local, sessions: new Map([...local.sessions, [NAVIGATOR, asking]]) },
    };

    const item = buildConstellationInbox({ hosts: HOSTS, models, views: fixture.views })
      .groups.find((g) => g.view.constellation.id === C1.constellation.id)
      ?.items.find((i) => i.kind === "navigator");

    expect(item?.request?.sessionId).toBe(NAVIGATOR);
    expect(item?.request?.title).toBe("Run bun test");
  });
});
