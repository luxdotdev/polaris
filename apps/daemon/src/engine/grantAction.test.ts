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
    "a Schedule's own words",
    { rpc: "schedules.create", detail: "Daily at 2:00" },
    "Daily at 2:00",
    true,
  ],
  [
    "a Schedule with a character replaced",
    { rpc: "schedules.create", detail: "In /tides\uFFFDModel: x" },
    "In /tides\uFFFDModel: x",
    false,
  ],
  [
    "a model with a line break in it",
    {
      rpc: "dispatch",
      command: Command.cases.SetModel.make({ sessionId, model: "gpt\nEffort: low", effort: null }),
    },
    "Set other to gpt\uFFFDEffort: low",
    false,
  ],
  [
    "a setting without its value",
    { rpc: "settings.set", settingKey: "visuals.level" },
    "settings.set · visuals.level",
    false,
  ],
  [
    "a new session, its worktree and effort",
    {
      rpc: "dispatch",
      command: Command.cases.StartSession.make({
        sessionId,
        workspaceId: WorkspaceId.make("w"),
        harness: "codex",
        placement: SessionPlacement.cases.NewWorktree.make({
          branch: "fix/tides",
          baseRef: "main",
        }),
        permissionMode: "supervised",
        model: null,
        effort: "high",
        daybreak: true,
        prompt: "Go",
        attachments: [],
      }),
    },
    "Start codex in w · supervised\nIn a new worktree: fix/tides from main\nModel: Harness default\nEffort: high\nDaybreak: on\nGo",
    true,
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
    "Stop the turn in other\nRestarts its server, which ends other sessions' turns too",
    true,
  ],
  ["a cut prompt", turn("x".repeat(601)), `Send a turn to other\n${"x".repeat(600)}…`, false],
  [
    "a model and its effort",
    {
      rpc: "dispatch",
      command: Command.cases.SetModel.make({ sessionId, model: null, effort: "max" }),
    },
    "Set other to the Harness default model\nEffort: max",
    true,
  ],
])("a grant showing %s", (_, action, detail, whole) => {
  expect(grantText(emptyModel, action)).toEqual(whole ? { detail, textExact: true } : { detail });
});
