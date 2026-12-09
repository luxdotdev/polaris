import { describe, expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import type { MissionItem } from "../model/types.ts";
import { missionItems } from "./items.ts";
import { type OpenActions, openItem } from "./open.ts";

const hosts = [hostView("local"), hostView("studio")];

const models = {
  local: hostModel([
    {
      id: "billing",
      sessions: [
        { id: "s1", state: "needs-you", title: "Migrate invoices" },
        { id: "w1", state: "working", title: "Ledger backfill", worker: true },
        { id: "s2", state: "failed", title: "Nightly export" },
      ],
    },
  ]),
  studio: hostModel([{ id: "webapp", sessions: [{ id: "s3", state: "working" }] }]),
};

const items = missionItems({
  hosts,
  models,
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
    setPaletteOpen: record("setPaletteOpen"),
    startNewSession: record("startNewSession"),
  };

  return { calls, context: { actions, hosts } };
};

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

  test("⌘↵ on a session selects it and opens its Turns in Review", () => {
    const { calls, context } = recorder();

    openItem(byTitle("Migrate invoices"), true, context);

    expect(calls[0]).toEqual([
      "selectSession",
      { hostKey: "local", sessionId: SessionId.make("s1") },
    ]);
    expect(calls.some(([name, arg]) => name === "setMode" && arg === "review")).toBe(true);
  });
});
