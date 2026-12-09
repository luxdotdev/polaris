import { describe, expect, test } from "bun:test";
import { SessionId, WorkspaceId } from "@polaris/protocol";
import type { SessionItem } from "../model/types.ts";
import { statusParts } from "./status.ts";

const NOW = Date.parse("2026-12-09T12:00:00Z");

const session = (id: string, patch: Partial<SessionItem>): SessionItem => ({
  kind: "session",
  id,
  title: id,
  aliases: [],
  hostKey: "local",
  sessionId: SessionId.make(id),
  workspaceId: WorkspaceId.make("w"),
  harness: "claude",
  state: "idle",
  needsYou: null,
  unseenSince: null,
  updatedAt: "2026-12-09T11:00:00Z",
  ...patch,
});

const text = (items: Parameters<typeof statusParts>[0], hosts = 2) =>
  statusParts(items, hosts, NOW)
    .map((p) => p.text)
    .join(" · ");

describe("the status line", () => {
  test("counts what needs the user, finished, working and hosts; zero parts are left out", () => {
    const items = [
      session("a", { state: "needs-you", needsYou: "approval" }),
      session("b", { state: "needs-you", needsYou: "question" }),
      session("c", { unseenSince: "2026-12-09T11:58:00Z" }),
      session("d", { state: "working" }),
    ];

    expect(text(items)).toBe("2 need you · 1 finished · 1 working · 2 hosts");
  });

  test("Finished drops a session 12 hours after its Turn ended", () => {
    expect(text([session("old", { unseenSince: "2026-12-08T23:59:00Z" })], 1)).toBe("1 host");
  });

  test("a starting session counts as working, as in the Working section", () => {
    expect(text([session("s", { state: "starting" })], 1)).toBe("1 working · 1 host");
  });

  test("no connected Host: the hosts part is left out like any zero", () => {
    expect(text([session("d", { state: "working" })], 0)).toBe("1 working");
  });

  test("only the needs-you part is in its signal colour", () => {
    const parts = statusParts([session("a", { needsYou: "failed" })], 1, NOW);

    expect(parts.map((p) => [p.text, p.needsYou])).toEqual([
      ["1 needs you", true],
      ["1 host", false],
    ]);
  });
});
