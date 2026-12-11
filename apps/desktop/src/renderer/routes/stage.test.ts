import { describe, expect, test } from "bun:test";
import { SessionId, WorkspaceId } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { VIEW_IDS } from "../../shared/views.ts";
import { Stage, stageOf, viewedOf } from "./stage.ts";

const SETTINGS = { section: "hosts", adding: false } as const;

const SHARED = { hostKey: "shared:friend", sessionId: SessionId.make("theirs") };

const DOMAINS = {
  mode: VIEW_IDS,
  settings: [null, SETTINGS],
  shared: [null, SHARED],
  pane: ["session", "new-session", "new-schedule"],
  hostKey: [null, "studio"],
  workspaceId: [null, WorkspaceId.make("repo")],
  sessionId: [null, SessionId.make("mine")],
} as const;

describe("the stage (15-11)", () => {
  test("Settings is the stage exactly when it is open, over every mode and pane", () => {
    forEveryCombination(DOMAINS, (input) => {
      expect(Stage.$is("Settings")(stageOf(input))).toBe(input.settings !== null);
    });
  });

  test("a session is on screen exactly when Orchestrate shows it: a shared one, or your own in its pane", () => {
    forEveryCombination(DOMAINS, (input) => {
      const viewed = viewedOf(stageOf(input));
      const orchestrate = input.settings === null && input.mode === "orchestrate";

      const own =
        input.shared === null &&
        input.pane === "session" &&
        input.hostKey !== null &&
        input.workspaceId !== null &&
        input.sessionId !== null;

      const mine = own ? { hostKey: input.hostKey, sessionId: input.sessionId } : null;
      const shown = input.shared ?? mine;

      expect<unknown>(viewed).toEqual(orchestrate ? shown : null);
    });
  });

  test("a new-session or schedule page is on stage only in Orchestrate, and waits in the setup without a Workspace", () => {
    forEveryCombination(DOMAINS, (input) => {
      const stage = stageOf(input);
      const page = Stage.$is("NewSession")(stage) || Stage.$is("NewSchedule")(stage);
      const waiting = Stage.$is("Setup")(stage) && stage.pending !== null;

      const asked =
        input.settings === null &&
        input.mode === "orchestrate" &&
        input.shared === null &&
        input.pane !== "session";

      const noWorkspace = input.hostKey === null || input.workspaceId === null;

      expect(page).toBe(asked && !noWorkspace);
      expect(waiting).toBe(asked && noWorkspace);
    });
  });

  test("another mode's view is the stage exactly when that mode is chosen and Settings is closed", () => {
    forEveryCombination(DOMAINS, (input) => {
      const stage = stageOf(input);
      const own = input.settings === null && input.mode !== "orchestrate";

      expect(Stage.$is("View")(stage) || Stage.$is("Review")(stage)).toBe(own);

      if (Stage.$is("View")(stage)) expect<string>(stage.mode).toBe(input.mode);
    });
  });
});
