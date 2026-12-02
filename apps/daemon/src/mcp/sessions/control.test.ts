import { describe, expect, test } from "bun:test";
import { type PermissionMode, WorkspaceId } from "@polaris/protocol";
import { safeSessionDefaults, sessionStartCommand } from "./control.ts";

const workspaceId = WorkspaceId.make("ws");

const fromClient = () =>
  sessionStartCommand({ workspaceId, harness: "codex" }, { prompt: "Work" }, safeSessionDefaults)
    .permissionMode;

const fromSession = (own: PermissionMode, asked?: PermissionMode) => {
  const input =
    asked === undefined ? { prompt: "Work" } : { prompt: "Work", permissionMode: asked };

  return sessionStartCommand(
    { workspaceId, harness: "codex", permissionMode: own },
    input,
    safeSessionDefaults
  ).permissionMode;
};

describe("a started session's permission mode", () => {
  test("defaults to auto, capped at the starting session's own mode", () => {
    expect(fromClient()).toBe("auto");
    expect(fromSession("full-access")).toBe("auto");
    expect(fromSession("auto")).toBe("auto");
    expect(fromSession("supervised")).toBe("supervised");
    expect(fromSession("plan")).toBe("plan");
  });

  test("a mode asked for is sent as asked, for the Engine to judge", () => {
    expect(fromSession("supervised", "full-access")).toBe("full-access");
  });
});
