import { expect, test } from "bun:test";
import type { PermissionMode } from "@polaris/protocol";
import { CURSOR, modeFor } from "./harnesses.ts";
import { CURSOR_SESSION } from "./testing/cursor.ts";

const offered = CURSOR_SESSION.modes.availableModes.map((mode) => mode.id);

test("Cursor CLI's modes come from its own table, never the generic one: no `ask`, no `auto` fallback", () => {
  const modes: ReadonlyArray<PermissionMode> = [
    "plan",
    "supervised",
    "auto-edits",
    "auto",
    "full-access",
  ];

  // A Cursor that someday offered `auto` or `default` still gets `agent` (or nothing for supervised).
  for (const available of [offered, [...offered, "auto", "default", "yolo"]])
    expect(modes.map((mode) => modeFor(mode, available, CURSOR))).toEqual([
      "plan",
      null,
      "agent",
      "agent",
      "agent",
    ]);
});
