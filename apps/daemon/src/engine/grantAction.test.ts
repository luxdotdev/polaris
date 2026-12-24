/** Whether a Grant Approval's text says all its action does, so a phone may answer from it (V-547). */
import { expect, test } from "bun:test";
import { Command, SessionId, SessionPlacement, WorkspaceId } from "@polaris/protocol";
import { emptyModel } from "../store/model.ts";
import { grantText } from "./grantAction.ts";
import type { SessionAction } from "./sessionGrantPolicy.ts";

const sessionId = SessionId.make("other");

const turn = (prompt: string) => ({
  rpc: "dispatch",
  command: Command.cases.SendTurn.make({ sessionId, prompt, attachments: [] }),
});

test.each<[string, SessionAction, string, boolean]>([
  ["a turn's whole prompt", turn("Run the tests"), "Send a turn to other\nRun the tests", true],
  [
    "a Schedule's own words, which leave out its end",
    { rpc: "schedules.create", detail: "Daily at 2:00" },
    "Daily at 2:00",
    false,
  ],
  [
    "a setting without its value",
    { rpc: "settings.set", settingKey: "visuals.level" },
    "settings.set · visuals.level",
    false,
  ],
  [
    "a new session without its placement",
    {
      rpc: "dispatch",
      command: Command.cases.StartSession.make({
        sessionId,
        workspaceId: WorkspaceId.make("w"),
        harness: "codex",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "Go",
        attachments: [],
      }),
    },
    "Start codex in w · supervised\nModel: Harness default\nGo",
    false,
  ],
  [
    "a plain stop",
    { rpc: "dispatch", command: Command.cases.Interrupt.make({ sessionId }) },
    "Stop the turn in other",
    true,
  ],
  [
    "a forced stop, which ends other sessions' turns too",
    { rpc: "dispatch", command: Command.cases.Interrupt.make({ sessionId, force: true }) },
    "Stop the turn in other",
    false,
  ],
  ["a cut prompt", turn("x".repeat(601)), `Send a turn to other\n${"x".repeat(600)}…`, false],
  [
    "a model without its effort",
    {
      rpc: "dispatch",
      command: Command.cases.SetModel.make({ sessionId, model: null, effort: "max" }),
    },
    "Set other to the Harness default model",
    false,
  ],
])("a grant showing %s", (_, action, detail, whole) => {
  expect(grantText(emptyModel, action)).toEqual(whole ? { detail, textExact: true } : { detail });
});
