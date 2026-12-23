import { afterEach, describe, expect, test } from "bun:test";
import {
  AgentSession,
  ConstellationId,
  SessionId,
  TaskId,
  WorktreeSetupRun,
} from "@polaris/protocol";
import type { HostModel } from "../../../store/hostModel.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { reviewRoute } from "../../../routes/review.ts";
import type { MissionItem } from "../model/types.ts";
import { request } from "../../needs-you/model/inbox.testing.ts";
import { rankQuery } from "../model/ranking.ts";
import { rowMeta } from "./copy.ts";
import { missionItems } from "./items.ts";
import { type OpenActions, openItem } from "./open.ts";
import { scopedResults } from "./prompt/prefix.ts";
import { schedulesFromSnapshot } from "../../../store/hostSchedules.ts";
import { editingStore } from "../../schedule/data/editing.ts";
import { fixtureSchedule } from "../../schedule/preview/fixtures.ts";

afterEach(() => {
  reviewRoute.setState({ subject: null });
  editingStore.setState({ byWorkspace: {} });
});

const hosts = [hostView("local"), hostView("studio")];

const models = {
  local: hostModel([
    {
      id: "billing",
      sessions: [
        { id: "s1", state: "needs-you", title: "Migrate invoices" },
        { id: "w1", state: "working", title: "Ledger backfill", worker: true },
        { id: "s2", state: "failed", title: "Nightly export" },
        { id: "b4", state: "failed", title: "B4 · Streamable-HTTP endpoint" },
      ],
    },
  ]),
  studio: hostModel([{ id: "webapp", sessions: [{ id: "s3", state: "working" }] }]),
};

/** B4's worktree setup failed before its first Attempt: unmarked, and in no graph's attempts. */
const setupFailed = (model: HostModel, id: string): HostModel => {
  const entry = model.sessions.get(id);

  if (entry === undefined) throw new Error(`no session ${id}`);

  const worktreeSetup = new WorktreeSetupRun({
    id: `${id}:setup:1`,
    constellationId: ConstellationId.make("c1"),
    taskId: TaskId.make("B4"),
    command: "bun install",
    cwd: entry.session.cwd,
    status: "failed",
    output: "",
    exitCode: 1,
    startedAt: entry.session.createdAt,
    endedAt: entry.session.createdAt,
  });

  const session = new AgentSession({ ...entry.session, worktreeSetup });

  return { ...model, sessions: new Map([...model.sessions, [id, { ...entry, session }]]) };
};

const items = missionItems({
  hosts,
  models: { ...models, local: setupFailed(models.local, "b4") },
  constellations: {},
  visibleViews: ["orchestrate"],
  hostKey: "local",
});

const byTitle = (title: string): MissionItem => {
  const item = items.find((i) => i.title === title);

  if (item === undefined) throw new Error(`no row titled ${title}`);

  return item;
};

describe("Mission Control rows from the store", () => {
  test("a Constellation worker is never its own row (ENG-586)", () => {
    expect(items.map((i) => i.title)).not.toContain("Ledger backfill");
  });

  test("a Task's session whose setup failed before any Attempt is not its own row", () => {
    expect(items.map((i) => i.title)).not.toContain("B4 · Streamable-HTTP endpoint");
  });

  test("sessions say why they need the user", () => {
    const reasons = items.flatMap((i) => (i.kind === "session" ? [[i.title, i.needsYou]] : []));

    expect(reasons).toEqual([
      ["Migrate invoices", "question"],
      ["Nightly export", "failed"],
      ["s3", null],
    ]);
  });

  test("every Host and Workspace is a row across Hosts", () => {
    const places = items.filter((i) => i.kind === "place" && i.hostKey !== null);

    expect(places.map((i) => i.title)).toEqual(["billing", "local", "webapp", "studio"]);
  });

  test("the registry's visible places are rows; hidden views, Review tabs and deep links are not", () => {
    const ids = items.flatMap((i) => (i.kind === "place" && i.hostKey === null ? [i.placeId] : []));

    expect(ids).toContain("view.orchestrate");
    expect(ids).toContain("settings.appearance");
    expect(ids).not.toContain("view.review");
    expect(ids.some((id) => id.startsWith("review.") || id.startsWith("link."))).toBe(false);
  });
});

const recorder = () => {
  const calls: Array<readonly [string, unknown]> = [];

  const record =
    (name: string) =>
    (...args: ReadonlyArray<unknown>) =>
      void calls.push([name, args[0]]);

  const actions: OpenActions = {
    selectSession: record("selectSession"),
    selectWorkspace: record("selectWorkspace"),
    selectHost: record("selectHost"),
    setMode: record("setMode"),
    openSettings: record("openSettings"),
    setPaletteOpen: (open, query) => void calls.push(["setPaletteOpen", { open, query }]),
    startNewSession: record("startNewSession"),
    openSchedules: (hostKey, workspaceId) =>
      void calls.push(["openSchedules", { hostKey, workspaceId }]),
  };

  return { calls, context: { actions, hosts } };
};

/** The session `id` with one pending request of `kind`, as the store folds it. */
const asking = (
  model: HostModel,
  id: string,
  kind: "command" | "question" | "secret"
): HostModel => {
  const entry = model.sessions.get(id);

  if (entry === undefined) throw new Error(`no session ${id}`);

  const pendingApprovals = [request(`r-${id}`, id, entry.session.createdAt, kind)];

  return { ...model, sessions: new Map([...model.sessions, [id, { ...entry, pendingApprovals }]]) };
};

describe("rows from Hosts, requests and unpinned Workspaces", () => {
  const sources = (local: HostModel, extra: Partial<Parameters<typeof missionItems>[0]> = {}) =>
    missionItems({
      hosts: [hostView("local")],
      models: { local },
      constellations: {},
      visibleViews: [],
      hostKey: "local",
      registry: { places: [] },
      ...extra,
    });

  test("a pending request says which it is: approval, question or secret request", () => {
    const base = hostModel([
      {
        id: "w",
        sessions: [
          { id: "cmd", state: "working" },
          { id: "ask", state: "working" },
          { id: "key", state: "working" },
        ],
      },
    ]);

    const model = asking(
      asking(asking(base, "cmd", "command"), "ask", "question"),
      "key",
      "secret"
    );

    const reasons = sources(model).flatMap((i) =>
      i.kind === "session" ? [[i.title, i.needsYou]] : []
    );

    expect(reasons).toEqual([
      ["cmd", "approval"],
      ["ask", "question"],
      ["key", "secret"],
    ]);
  });

  test("a Host with no snapshot yet (Offline, Reconnecting) is still a row", () => {
    const items = sources(hostModel([]), {
      hosts: [hostView("local"), hostView("away", "offline")],
    });

    expect(items.filter((i) => i.kind === "place").map((i) => i.title)).toEqual(["local", "away"]);
  });

  test('an unpinned Workspace is found by "hidden" and says so in its meta lane', () => {
    const items = sources(hostModel([{ id: "shown" }, { id: "attic", hidden: true }]));

    expect(rankQuery(items, "hidden", new Set()).map((i) => i.title)).toEqual(["attic"]);
    expect(items.filter((i) => i.kind === "place").map((i) => [i.title, rowMeta(i, 0)])).toEqual([
      ["shown", ""],
      ["attic", "not pinned"],
      ["local", ""],
    ]);
  });
});

describe("opening a row", () => {
  test("a Workspace opens that Workspace on its own Host", () => {
    const { calls, context } = recorder();

    openItem(byTitle("webapp"), false, context);

    expect(calls).toEqual([["selectWorkspace", { hostKey: "studio", workspaceId: "webapp" }]]);
  });

  test("a registry place opens through its target", () => {
    const { calls, context } = recorder();
    const settings = items.find((i) => i.kind === "place" && i.placeId === "settings.appearance");

    if (settings === undefined) throw new Error("no Appearance row");
    openItem(settings, false, context);

    expect(calls).toEqual([["openSettings", "appearance"]]);
  });

  test("a Host selects that Host", () => {
    const { calls, context } = recorder();

    openItem(byTitle("studio"), false, context);

    expect(calls).toEqual([["selectHost", "studio"]]);
  });

  test("the `>` row hands the query typed after it to the Command Palette", () => {
    const { calls, context } = recorder();
    const [row] = scopedResults(items, "commands", "restart");

    if (row === undefined) throw new Error("no Command Palette row");
    openItem(row, false, context);

    expect(calls).toEqual([["setPaletteOpen", { open: true, query: "restart" }]]);
  });

  test("⌘↵ on a session selects it and opens its Turns in Review", () => {
    const { calls, context } = recorder();

    openItem(byTitle("Migrate invoices"), true, context);

    expect(calls[0]).toEqual([
      "selectSession",
      { hostKey: "local", sessionId: SessionId.make("s1") },
    ]);
    expect(calls.slice(1)).toEqual([["setMode", "review"]]);
    expect(reviewRoute.getState().subject).toEqual({
      kind: "session",
      hostKey: "local",
      sessionId: SessionId.make("s1"),
    });
  });
});

describe("Schedules", () => {
  const paused = fixtureSchedule(2, {
    message: "Rotate the staging certificates\nand open a pull request",
    state: "paused",
    pauseReason: "requested",
    nextFiringAt: null,
  });

  const scheduled = missionItems({
    hosts: [hostView("studio")],
    models: {
      studio: {
        ...models.studio,
        schedules: schedulesFromSnapshot([
          fixtureSchedule(1, { message: "Triage new issues" }),
          paused,
        ]),
      },
    },
    constellations: {},
    visibleViews: [],
    hostKey: "studio",
    registry: { places: [] },
    now: new Date("2026-12-10T15:00:00Z"),
  });

  test.each([
    ["its message", "triage"],
    ["its rule's reading", "weekdays at 9"],
  ])("a Schedule is found by %s", (_, query) => {
    expect(rankQuery(scheduled, query, new Set()).map((i) => i.title)).toContain(
      "Triage new issues"
    );
  });

  test("a paused Schedule's row says paused, titled by its message's first line", () => {
    const row = scheduled.find((i) => i.title === "Rotate the staging certificates");

    expect(row === undefined ? null : rowMeta(row, 0)).toBe("paused");
  });

  test("opening a Schedule opens its Workspace's schedule page with it loaded", () => {
    const { calls, context } = recorder();
    const row = scheduled.find((i) => i.title === "Triage new issues");

    if (row === undefined) throw new Error("no Schedule row");
    openItem(row, false, context);

    expect(calls).toEqual([["openSchedules", { hostKey: "studio", workspaceId: "webapp" }]]);
    expect(editingStore.getState().byWorkspace).toMatchObject({
      [`studio\u0000webapp`]: fixtureSchedule(1).id,
    });
  });
});
