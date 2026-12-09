import { describe, expect, test } from "bun:test";
import { HostId, SessionId, WorkspaceId } from "@polaris/protocol";
import type { DeepLink } from "../../../../shared/deepLink.ts";
import { VIEW_IDS } from "../../../../shared/views.ts";
import { DEEP_LINK_OPENERS } from "../../../routes/deepLink.ts";
import type { SettingsSection } from "../../../routes/selection.ts";
import { PULL_TABS } from "../../review/overview/model/tabs.ts";
import {
  type Place,
  type PlaceKind,
  PLACES,
  placeById,
  placeForDeepLink,
  placesOfKind,
  settingsNav,
  visiblePlaces,
} from "./index.ts";

// Exhaustive by type: a new SettingsSection fails typecheck here until it is listed.
const ALL_SECTIONS: Readonly<Record<SettingsSection, true>> = {
  account: true,
  keyboard: true,
  appearance: true,
  views: true,
  sessions: true,
  workspaces: true,
  editor: true,
  traces: true,
  memory: true,
  harnesses: true,
  constellations: true,
  usage: true,
  hosts: true,
  attachments: true,
  extensions: true,
  devices: true,
  voice: true,
  reviewer: true,
  github: true,
  about: true,
};

// Exhaustive by type: one sample per link target.
type SampleLinks = { readonly [T in DeepLink["target"]]: Extract<DeepLink, { target: T }> };

const SAMPLE_LINKS: SampleLinks = {
  docs: { target: "docs", slug: "quickstart" },
  session: { target: "session", hostId: HostId.make("h"), sessionId: SessionId.make("s") },
  workspace: { target: "workspace", hostId: HostId.make("h"), workspaceId: WorkspaceId.make("w") },
};

const sections = Object.keys(ALL_SECTIONS).toSorted();

const targetOf = (place: Place): string => {
  switch (place.target.kind) {
    case "view":
      return place.target.view;
    case "settings":
      return place.target.section;
    case "review-tab":
      return place.target.tab;
    case "deep-link":
      return place.target.target;
  }
};

const targets = (kind: PlaceKind) => placesOfKind(PLACES, kind).map(targetOf);

describe("the registry of places", () => {
  test("ids are unique", () => {
    const ids = PLACES.places.map((p) => p.id);

    expect(new Set(ids).size).toBe(ids.length);
  });

  test("holds every view, Settings section, Review tab and deep link target once", () => {
    expect(targets("view")).toEqual([...VIEW_IDS]);
    expect(targets("settings").toSorted()).toEqual(sections);
    expect(targets("review-tab")).toEqual([...PULL_TABS]);
    expect(targets("deep-link").toSorted()).toEqual(Object.keys(SAMPLE_LINKS).toSorted());
  });

  test("the sidebar's Settings list shows every section exactly once", () => {
    const nav = settingsNav(PLACES);
    const listed: Array<string> = [...nav.groups.flatMap((g) => g.sections), ...nav.foot];

    expect(listed.toSorted()).toEqual(sections);
    expect(nav.foot).toEqual(["about"]);
    expect(nav.groups.map((g) => g.title)[0]).toBe("General");
  });

  test("every deep link resolves to its place, and deepLink.ts opens each deep-link place", () => {
    for (const link of Object.values(SAMPLE_LINKS)) {
      expect(placeForDeepLink(PLACES, link)?.id).toBe(`link.${link.target}`);
    }

    expect(Object.keys(DEEP_LINK_OPENERS).toSorted()).toEqual(targets("deep-link").toSorted());
  });

  test("hidden views and their Review tabs leave Mission Control; deep links never show", () => {
    const shown = visiblePlaces(PLACES, { visibleViews: ["orchestrate", "edit"], hostKey: null });
    const ids = shown.map((p) => p.id);

    expect(ids).toContain("view.edit");
    expect(ids).not.toContain("view.review");
    expect(ids.some((id) => id.startsWith("review."))).toBe(false);
    expect(ids.some((id) => id.startsWith("link."))).toBe(false);
    expect(ids).toContain("settings.hosts");
  });

  test("names are product copy and aliases carry Settings keywords", () => {
    expect(placeById(PLACES, "view.edit")?.name).toBe("Editor");
    expect(placeById(PLACES, "view.edit")?.aliases).toContain("Edit");
    expect(placeById(PLACES, "settings.github")?.name).toBe("GitHub accounts");
    expect(placeById(PLACES, "settings.github")?.aliases).toContain("github");
  });
});
