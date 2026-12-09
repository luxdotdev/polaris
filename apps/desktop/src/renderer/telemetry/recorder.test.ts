import { expect, test } from "bun:test";
import type { SessionState } from "@polaris/protocol";
import { hostModel, hostView } from "../routes/fixtures.testing.ts";
import type { HostModel } from "../store/hostModel.ts";
import { initialState } from "../store/store.ts";
import { createRecorder, milestonesIn } from "./recorder.ts";

const withTurns = (model: HostModel, turnCount: number, state: SessionState): HostModel => ({
  ...model,
  sessions: new Map(
    [...model.sessions].map(([id, entry]) => [
      id,
      { ...entry, session: { ...entry.session, turnCount, state } },
    ])
  ),
});

test.each([
  ["no Host connected", "reconnecting", [], 0, "idle", []],
  ["a connected Host", "connected", [], 0, "idle", ["first-host"]],
  ["a Workspace", "connected", [{ id: "w1" }], 0, "idle", ["first-host", "first-workspace"]],
  [
    "a session whose first Turn still works",
    "connected",
    [{ id: "w1", sessions: [{ id: "s1", state: "working" }] }],
    1,
    "working",
    ["first-host", "first-workspace", "first-session"],
  ],
  [
    "a session whose first Turn ended",
    "connected",
    [{ id: "w1", sessions: [{ id: "s1", state: "idle" }] }],
    1,
    "idle",
    ["first-host", "first-workspace", "first-session", "first-turn-completed"],
  ],
] as const)("%s", (_name, connection, workspaces, turns, state, expected) => {
  const model = withTurns(hostModel(workspaces), turns, state);

  expect(
    milestonesIn({
      ...initialState,
      hosts: [hostView("local", connection)],
      hostModels: { local: model },
    })
  ).toEqual([...expected]);
});

test("a batch carries what happened since the last one, each milestone only once", () => {
  const recorder = createRecorder();

  recorder.milestones(["first-host"]);
  recorder.workspaceSwitch(40);
  recorder.feature("review");
  recorder.feature("review");
  recorder.longFrame(70);
  recorder.longTask();
  recorder.hosts(3);

  expect(recorder.take()).toEqual({
    workspaceSwitchMs: [40],
    longFrames: [70],
    longTasks: 1,
    features: [{ feature: "review", count: 2 }],
    milestones: ["first-host"],
    hostCount: 3,
  });

  recorder.milestones(["first-host"]);
  expect(recorder.dirty()).toBe(false);
  recorder.milestones(["first-host", "first-workspace"]);
  expect(recorder.take()).toMatchObject({
    workspaceSwitchMs: [],
    features: [],
    milestones: ["first-workspace"],
  });
});
