/** The Agent Session Exposure maps: the selected one in the Workspace, else its newest. */
import { SessionId, WorkspaceId } from "@polaris/protocol";
import { expect, test } from "bun:test";
import { sessionFor } from "./session.ts";

const W = WorkspaceId.make("w");

const OTHER = WorkspaceId.make("other");

const entry = (id: string, workspaceId: WorkspaceId, updatedAt: string) =>
  // SAFETY: sessionFor reads only the session's id, Workspace and updatedAt.
  ({ session: { id: SessionId.make(id), workspaceId, updatedAt } }) as never;

const sessions = [
  entry("old", W, "2026-01-01T00:00:00Z"),
  entry("new", W, "2026-02-01T00:00:00Z"),
  entry("older", W, "2025-12-01T00:00:00Z"),
  entry("elsewhere", OTHER, "2026-03-01T00:00:00Z"),
];

test.each([
  ["old", "old"],
  [null, "new"],
  ["elsewhere", "new"],
] as const)("selected %s → %s", (selected, expected) => {
  expect(sessionFor(sessions, W, selected === null ? null : SessionId.make(selected))).toBe(
    SessionId.make(expected)
  );
});

test("a Workspace no agent has worked in has none", () => {
  expect(sessionFor(sessions, WorkspaceId.make("empty"), null)).toBeNull();
});
