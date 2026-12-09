import { expect, test } from "bun:test";
import { Schema } from "effect";
import { SessionSummary } from "./index.ts";

const at = "2026-12-08T00:00:00.000Z";

const session = {
  id: "s",
  workspaceId: "w",
  harness: "codex",
  title: "test",
  cwd: "/repo",
  worktreeId: null,
  state: "idle",
  permissionMode: "supervised",
  model: null,
  effort: null,
  parentSessionId: null,
  forkedFromTurnId: null,
  harnessCursor: null,
  turnCount: 1,
  contextUsage: null,
  lastError: null,
  createdAt: at,
  updatedAt: at,
};

const summaryJson = Schema.toCodecJson(SessionSummary);

test("an Unseen session summary keeps when it became Unseen across the wire", () => {
  const decoded = Schema.decodeUnknownSync(summaryJson)({
    session,
    pendingApprovals: [],
    lastTurnPreview: null,
    unseenSince: at,
  });

  const again = Schema.decodeUnknownSync(summaryJson)(Schema.encodeSync(summaryJson)(decoded));

  expect(again.unseenSince).toBe(at);
});
