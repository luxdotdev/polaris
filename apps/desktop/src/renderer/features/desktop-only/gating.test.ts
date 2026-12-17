/** What the Web App hides because its RPCs are Desktop App only (ENG-1705), against the Desktop App. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { VIEW_IDS } from "../../../shared/views.ts";
import type { SettingsSection } from "../../routes/selection.ts";
import { installFakeBridge, type FakeBridge } from "../../test/bridge.testing.ts";
import { actAs, CLIENTS } from "../../test/client.testing.ts";
import { standInBridge } from "../bridge.ts";
import { readHostImage } from "../host-images/index.ts";
import {
  PLACES,
  sectionEnabled,
  sectionInDesktopApp,
  settingsNav,
} from "../mission-control/places/index.ts";
import { earlierVerdicts } from "../risk/data/actions.ts";
import { branchLine } from "../session/output/gitStatus.ts";
import { desktopOnlyViewsNote, offeredViews } from "../settings/model/views.ts";

const LOCAL_SECTIONS: ReadonlyArray<SettingsSection> = [
  "traces",
  "memory",
  "constellations",
  "usage",
  "attachments",
  "extensions",
  "voice",
  "reviewer",
];

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
});

afterEach(() => standInBridge(null));

describe.each(CLIENTS)("the %s", (client) => {
  const web = client === "Web App";

  beforeEach(() => actAs(client));

  test("offers Data, Traces, Requests, Vulnerabilities and Exposure only in the Desktop App", () => {
    expect(offeredViews(VIEW_IDS)).toEqual(
      web
        ? ["orchestrate", "review"]
        : [
            "orchestrate",
            "review",
            "edit",
            "data",
            "traces",
            "requests",
            "vulnerabilities",
            "exposure",
          ]
    );
    expect(desktopOnlyViewsNote()).toBe(
      web
        ? "Editor, Data, Traces, Requests, Vulnerabilities and Exposure are in the Desktop App."
        : null
    );
  });

  test("lists the local-only Settings sections only in the Desktop App, and says where they are", () => {
    const nav = settingsNav(PLACES);
    const listed = new Set([...nav.groups.flatMap((g) => g.sections), ...nav.foot]);

    for (const section of LOCAL_SECTIONS) {
      expect([section, listed.has(section), sectionEnabled(section)]).toEqual([
        section,
        !web,
        !web,
      ]);
      expect([section, sectionInDesktopApp(section)]).toEqual([section, web]);
    }

    // A section hidden for another reason still lands on About, not this notice.
    expect(sectionInDesktopApp("hosts")).toBe(false);
  });

  test("reads a Host image only in the Desktop App", async () => {
    bridge.refuse("files.read", { code: "Internal", message: "ENOENT" });
    const image = await readHostImage("local", "/tmp/shot.png");

    expect(bridge.methods()).toEqual(web ? [] : ["files.read"]);

    if (web) expect(image).toEqual({ kind: "failed", reason: "desktop-only" });
  });

  test("asks for earlier verdicts only in the Desktop App", async () => {
    bridge.answerOk("review.verdicts", []);
    await earlierVerdicts("local", "finding-1");

    expect(bridge.methods()).toEqual(web ? [] : ["review.verdicts"]);
  });
});

test("a Client that may not read git status shows no branch line, not 'Not a git repository'", () => {
  expect(branchLine({ kind: "unavailable" }, false)).toBeNull();
});
