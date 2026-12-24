import { describe, expect, test } from "bun:test";
import {
  decideDeviceAccess,
  SessionPlacement,
  Timestamp,
  Workspace,
  WorkspaceId,
  withWorkspace,
} from "@polaris/protocol";
import {
  branchFromPrompt,
  defaultTarget,
  failureText,
  lastUsedModel,
  newSessionId,
  parsePermissionModes,
  permissionModeOn,
  pinnedWorkspaces,
  PERMISSION_MODES,
  permissionModesOn,
  startingMode,
  type PermissionModes,
  recentChips,
  type SheetHost,
  startCommand,
  worktreeCaption,
} from "./model.ts";

const workspace = (id: string, path: string, hidden = false) =>
  Workspace.make({
    id: WorkspaceId.make(id),
    path,
    name: path.split("/").at(-1) ?? id,
    isGitRepo: true,
    worktreeRoot: `${path}.worktrees`,
    hidden,
    registeredAt: Timestamp.make("2026-10-01T00:00:00Z"),
  });

const host = (patch: Partial<SheetHost> & Pick<SheetHost, "hostId">): SheetHost => ({
  hostName: patch.hostId,
  connected: true,
  state: "connected",
  latencyMs: 4,
  route: null,
  homeDir: "/Users/lucas",
  workspaces: [],
  sessions: [],
  forkable: null,
  capabilities: [],
  ...patch,
});

const studio = host({
  hostId: "studio",
  hostName: "Vega Studio",
  workspaces: [
    withWorkspace(workspace("polaris", "/Users/lucas/code/polaris"), { position: 0 }),
    withWorkspace(workspace("dcai", "/srv/dcai"), { position: 1 }),
  ],
  sessions: [
    { workspaceId: "dcai", harness: "codex", updatedAt: "2026-10-26T10:00:00Z" },
    { workspaceId: "polaris", harness: "claude", updatedAt: "2026-10-27T09:00:00Z" },
  ],
});

const vm = host({
  hostId: "vm",
  workspaces: [workspace("homes", "/home/lucas/nj-homes")],
  sessions: [{ workspaceId: "homes", harness: "claude", updatedAt: "2026-10-27T11:00:00Z" }],
});

describe("defaultTarget", () => {
  test("is the last used workspace across connected hosts, with its host", () => {
    expect(defaultTarget([studio, vm])).toEqual({ hostId: "vm", workspaceId: "homes" });
  });

  test("skips a host that isn't connected", () => {
    expect(defaultTarget([studio, { ...vm, connected: false }])).toEqual({
      hostId: "studio",
      workspaceId: "polaris",
    });
  });

  test("takes the workspace it was opened for over the last used one", () => {
    expect(defaultTarget([studio, vm], "dcai")).toEqual({ hostId: "studio", workspaceId: "dcai" });
  });

  // ENG-494: "New agent session on {host}" from the host's long-press menu.
  test("keeps to the host it was opened for: its last used workspace, else its first", () => {
    expect(defaultTarget([studio, vm], undefined, "studio")).toEqual({
      hostId: "studio",
      workspaceId: "polaris",
    });
    expect(defaultTarget([{ ...studio, sessions: [] }, vm], undefined, "studio")).toEqual({
      hostId: "studio",
      workspaceId: "polaris",
    });
  });

  test("falls back to the last used workspace when the host it was opened for drops", () => {
    expect(defaultTarget([{ ...studio, connected: false }, vm], undefined, "studio")).toEqual({
      hostId: "vm",
      workspaceId: "homes",
    });
  });

  test("without a session yet, it is the first workspace in the user's order (ENG-1755)", () => {
    const placed = (id: string, position: number) =>
      withWorkspace(workspace(id, `/code/${id}`), { position });

    const fresh = host({
      hostId: "fresh",
      workspaces: [workspace("new", "/code/new"), placed("second", 1), placed("first", 0)],
    });

    expect(pinnedWorkspaces(fresh).map((w) => String(w.id))).toEqual(["first", "second", "new"]);
    expect(defaultTarget([fresh])).toEqual({ hostId: "fresh", workspaceId: "first" });
  });

  test("never lands on a workspace that isn't pinned", () => {
    const hidden = {
      ...vm,
      workspaces: [workspace("homes", "/home/lucas/nj-homes", true)],
    };

    expect(defaultTarget([studio, hidden])).toEqual({ hostId: "studio", workspaceId: "polaris" });
  });

  test("falls back to the first workspace when nothing ran yet, and to none without one", () => {
    expect(defaultTarget([{ ...studio, sessions: [] }])).toEqual({
      hostId: "studio",
      workspaceId: "polaris",
    });
    expect(defaultTarget([host({ hostId: "empty" })])).toBeNull();
  });
});

describe("recentChips", () => {
  test("the newest sessions' workspaces, once each, without the current one", () => {
    const busy = {
      ...studio,
      sessions: [
        ...studio.sessions,
        { workspaceId: "dcai", harness: "claude", updatedAt: "2026-10-27T12:00:00Z" },
      ],
    };

    expect(
      recentChips([busy, vm], { hostId: "studio", workspaceId: "polaris" }).map((c) => c.name)
    ).toEqual(["dcai", "nj-homes"]);
  });

  test("a workspace on another host names that host; one on the current host doesn't", () => {
    expect(recentChips([studio, vm], { hostId: "studio", workspaceId: "polaris" })).toEqual([
      { target: { hostId: "vm", workspaceId: "homes" }, name: "nj-homes", hostName: "vm" },
      { target: { hostId: "studio", workspaceId: "dcai" }, name: "dcai", hostName: null },
    ]);
  });

  test("leaves out hosts that aren't connected and workspaces that aren't pinned", () => {
    const hidden = { ...studio, workspaces: [workspace("dcai", "/srv/dcai", true)] };

    expect(recentChips([hidden, { ...vm, connected: false }], null)).toEqual([]);
  });
});

test("a new session opens on the model the host's newest session on that harness ran", () => {
  const used = host({
    hostId: "studio",
    sessions: [
      {
        workspaceId: "polaris",
        harness: "claude",
        model: "claude-opus-5-5",
        updatedAt: "2026-10-27T09:00:00Z",
      },
      {
        workspaceId: "polaris",
        harness: "claude",
        model: "claude-sonnet-5-5",
        updatedAt: "2026-10-26T09:00:00Z",
      },
      {
        workspaceId: "polaris",
        harness: "codex",
        model: "gpt-6",
        updatedAt: "2026-10-28T09:00:00Z",
      },
    ],
  });

  expect(lastUsedModel(used, "claude")).toBe("claude-opus-5-5");
  expect(lastUsedModel(used, "opencode")).toBeNull();
});

const planning: SheetHost = { ...studio, capabilities: ["session.plan-mode"] };

test("the sheet offers the Desktop App's five modes, without Plan on a host that lacks it", () => {
  expect(permissionModesOn(planning).map((p) => [p.label, p.detail])).toEqual([
    ["Plan", "Reads and plans, asks before any edit"],
    ["Supervised", "Asks before edits and commands"],
    ["Auto edits", "Edits freely, asks before commands"],
    ["Auto", "Asks only for risky actions"],
    ["Full access", "Never asks"],
  ]);
  expect(permissionModesOn(studio).map((p) => p.mode)).toEqual([
    "supervised",
    "auto-edits",
    "auto",
    "full-access",
  ]);
});

test.each([
  [planning, undefined, "auto"],
  [studio, undefined, "auto"],
  [planning, "full-access", "full-access"],
  [studio, "auto", "auto"],
  [studio, "plan", "supervised"],
] as const)("a host opens on its last mode or auto (%#)", (host, remembered, mode) => {
  expect(permissionModeOn(host, remembered)).toBe(mode);
});

test.each<[string | null, PermissionModes]>([
  ['{"studio":"full-access","vm":"plan"}', { studio: "full-access", vm: "plan" }],
  [null, {}],
  ["not json", {}],
  ['{"studio":"yolo"}', {}],
])("the remembered modes read from %p", (text, modes) => {
  expect(parsePermissionModes(text)).toEqual(modes);
});

test("the worktree caption shows the path under home, or the branch it will take", () => {
  const polaris = workspace("polaris", "/Users/lucas/code/polaris");

  expect(worktreeCaption(false, polaris, "/Users/lucas", "")).toBe(
    "Off: runs in ~/code/polaris, in place"
  );
  expect(worktreeCaption(false, workspace("dcai", "/srv/dcai"), "/Users/lucas", "")).toBe(
    "Off: runs in /srv/dcai, in place"
  );
  expect(worktreeCaption(true, polaris, "/Users/lucas", "polaris/fix-it-3f9a")).toBe(
    "On: works on polaris/fix-it-3f9a"
  );
});

describe("startCommand", () => {
  const base = {
    sessionId: newSessionId(),
    workspaceId: WorkspaceId.make("polaris"),
    harness: "claude",
    model: "claude-opus-5-5",
    prompt: "  Sketch how the relay could resume a dropped phone connection.  ",
    permissionMode: "supervised" as const,
    capabilities: [],
  };

  test.each([
    ["plan", ["session.plan-mode"], "plan"],
    ["plan", [], "supervised"],
    ["supervised", ["session.plan-mode"], "supervised"],
    ["auto-edits", [], "auto-edits"],
    ["auto", [], "auto"],
    ["full-access", ["session.plan-mode"], "full-access"],
  ] as const)("%p on a host with %p starts %p", (permissionMode, capabilities, mode) => {
    expect(
      startCommand({ ...base, permissionMode, capabilities, newWorktree: false })
    ).toMatchObject({ permissionMode: mode });
  });

  test("starts in place, supervised, with the trimmed prompt and the picked model", () => {
    expect(startCommand({ ...base, newWorktree: false })).toMatchObject({
      placement: SessionPlacement.cases.InPlace.make({}),
      permissionMode: "supervised",
      model: "claude-opus-5-5",
      prompt: "Sketch how the relay could resume a dropped phone connection.",
    });
  });

  test("a new worktree takes a branch from the prompt and the session's id", () => {
    const command = startCommand({ ...base, model: null, newWorktree: true });

    expect(command).toMatchObject({
      model: null,
      placement: SessionPlacement.cases.NewWorktree.make({
        branch: `polaris/sketch-how-the-relay-could-${base.sessionId.slice(0, 4)}`,
        baseRef: null,
      }),
    });
  });

  test.each([
    [true, ["session.daybreak"], true],
    [true, [], "absent"],
    [false, ["session.daybreak"], "absent"],
  ] as const)("Daybreak %p on a host with %p sends %p", (daybreak, capabilities, sent) => {
    const command = startCommand({ ...base, daybreak, capabilities, newWorktree: false });

    expect("daybreak" in command ? command.daybreak : "absent").toBe(sent);
  });

  // RX3-1, ENG-458: a Linked Device's gate admits every StartSession the sheet can send.
  test.each(
    (["plan", "supervised", "auto-edits", "auto", "full-access"] as const).flatMap((mode) => [
      [mode, true] as const,
      [mode, false] as const,
    ])
  )(
    "the Host admits Start from a Linked Device: %p, new worktree %p",
    (permissionMode, newWorktree) => {
      const command = startCommand({
        ...base,
        permissionMode,
        newWorktree,
        capabilities: ["session.plan-mode"],
      });

      expect(decideDeviceAccess("dispatch", command._tag, command)).toBeNull();
    }
  );

  test("a branch carries its session's id, so two sessions with the same prompt get their own", () => {
    const [first, second] = [
      "3f9a0000-0000-4000-8000-000000000000",
      "c07e0000-0000-4000-8000-000000000000",
    ].map((id) => branchFromPrompt(base.prompt, id));

    expect(first).toEndWith("-3f9a");
    expect(second).toEndWith("-c07e");
  });
});

describe("the mode a new session starts in (ENG-1052)", () => {
  const cursor = PERMISSION_MODES.filter((p) => p.mode !== "supervised");

  test("a remembered mode the Harness can't keep becomes auto-edits, with a note naming the Harness", () => {
    expect(
      startingMode({ wanted: "supervised", offered: cursor, harnessName: "Cursor CLI" })
    ).toEqual({
      mode: "auto-edits",
      note: "Cursor CLI can't ask before edits, so this session starts on auto edits.",
    });
  });

  test("a mode it keeps starts as asked, with no note", () => {
    expect(startingMode({ wanted: "auto", offered: cursor, harnessName: "Cursor CLI" })).toEqual({
      mode: "auto",
      note: null,
    });
  });

  test("an unknown start failure uses a concrete fallback line", () => {
    expect(failureText(null)).toBe("Couldn't start the session");
    expect(failureText({ code: 500 })).toBe("Couldn't start the session");
    expect(failureText("Host offline")).toBe("Host offline");
  });
});
