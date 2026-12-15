import { describe, expect, test } from "bun:test";
import { SessionId, WorkspaceId } from "@polaris/protocol";
import type { PermissionMode } from "@polaris/protocol";
import { type SheetHost, startCommand } from "./model.ts";
import { permissionChoiceOf } from "./permissionChoice.ts";

const host = (hostId: string, capabilities: SheetHost["capabilities"]): SheetHost => ({
  hostId,
  hostName: hostId,
  connected: true,
  state: "connected",
  latencyMs: 4,
  route: null,
  homeDir: null,
  workspaces: [],
  sessions: [],
  capabilities,
});

const studio = host("studio", ["session.plan-mode"]);

const pi = host("pi", []);

type Driver = { readonly name: string; readonly permissionModes: ReadonlyArray<PermissionMode> };

const claude: Driver = { name: "Claude Code", permissionModes: [] };

/** What StartSession carries when Send goes with the chip's pick on `on`. */
const started = (on: SheetHost, mode: PermissionMode, pickedOn = on, harness: Driver = claude) => {
  const choice = permissionChoiceOf({
    host: on,
    harness,
    picked: { hostId: pickedOn.hostId, mode },
    remembered: {},
  });

  const command = startCommand({
    sessionId: SessionId.make("s1"),
    workspaceId: WorkspaceId.make("w1"),
    harness: "claude",
    model: null,
    prompt: "Fix the relay",
    newWorktree: false,
    permissionMode: choice.mode,
    capabilities: on.capabilities,
  });

  return { note: choice.note, mode: "permissionMode" in command ? command.permissionMode : null };
};

describe("the permission chip's pick reaches StartSession", () => {
  test("a pick is the mode the session starts in", () => {
    expect(started(studio, "full-access").mode).toBe("full-access");
    expect(started(studio, "plan").mode).toBe("plan");
  });

  test("a Host without plan mode starts supervised", () => {
    expect(started(pi, "plan").mode).toBe("supervised");
  });

  test("a pick made on another Host doesn't carry over", () => {
    const unpicked = permissionChoiceOf({
      host: pi,
      harness: claude,
      picked: null,
      remembered: {},
    });

    expect(unpicked.mode).not.toBe("full-access");
    expect(started(pi, "full-access", studio).mode).toBe(unpicked.mode);
  });

  test("a Harness that can't keep it starts on auto edits, and says so", () => {
    const codex: Driver = { name: "Codex", permissionModes: ["auto-edits", "full-access"] };

    expect(started(studio, "plan", studio, codex)).toEqual({
      mode: "auto-edits",
      note: "Codex can't plan before editing, so this session starts on auto edits.",
    });
  });
});
