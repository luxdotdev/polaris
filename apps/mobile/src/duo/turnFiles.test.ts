import { describe, expect, test } from "bun:test";
import { answered, answerFor } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { Option } from "effect";
import type { TurnFiles } from "./contextRows.ts";
import { type FilesInput, turnFilesOf } from "./turnFiles.ts";

const focused: FilesInput = {
  turnId: "t-2",
  head: "c-2",
  cwd: "/code/polaris",
  repo: "/code/polaris",
};

const READ_FOR = {
  nothing: null,
  "this Turn": focused,
  "the Turn before": { ...focused, turnId: "t-1", head: "c-1" },
  "this Turn before its checkpoint moved": { ...focused, head: "c-1" },
  "another Workspace's repo": { ...focused, repo: "/code/sightline" },
} as const;

const RESULTS: Record<"ready" | "failed", TurnFiles> = {
  ready: { kind: "ready", files: [], summary: null },
  failed: { kind: "failed", message: "git exited 128", summary: null },
};

const DOMAINS = {
  turn: ["none", "working", "ended"],
  live: [false, true],
  readFor: [
    "nothing",
    "this Turn",
    "the Turn before",
    "this Turn before its checkpoint moved",
    "another Workspace's repo",
  ],
  result: ["ready", "failed"],
} as const;

const filesOf = (c: {
  readonly turn: "none" | "working" | "ended";
  readonly live: boolean;
  readonly readFor: keyof typeof READ_FOR;
  readonly result: "ready" | "failed";
}) => {
  const asked = READ_FOR[c.readFor];
  const read = asked === null ? null : answered(asked, RESULTS[c.result]);

  return turnFilesOf({ turn: c.turn, live: c.live, read: answerFor(read, focused) });
};

describe("the focused Turn's diff (18-5)", () => {
  test("a diff or its failure shows exactly when it was read for this Turn, checkpoint and repo", () => {
    forEveryCombination(DOMAINS, (c) => {
      const files = filesOf(c);
      const mine = c.turn === "ended" && c.readFor === "this Turn";

      expect(files.kind === "ready" || files.kind === "failed").toBe(mine);

      if (mine) expect(files).toBe(RESULTS[c.result]);
    });
  });

  test("with the Host away and nothing read for this Turn, it says so rather than Loading", () => {
    forEveryCombination(DOMAINS, (c) => {
      const kind = filesOf(c).kind;
      const unread = c.turn === "none" || (c.turn === "ended" && c.readFor !== "this Turn");

      expect(kind === "away").toBe(unread && !c.live);
      expect(kind === "loading").toBe(unread && c.live);
    });
  });

  test("a Host away on first focus reads away, not loading for ever", () => {
    expect(turnFilesOf({ turn: "none", live: false, read: Option.none() })).toEqual({
      kind: "away",
    });
  });

  test("a working Turn waits for its end, whatever was read before", () => {
    forEveryCombination(DOMAINS, (c) => {
      expect(filesOf(c).kind === "working").toBe(c.turn === "working");
    });
  });
});
