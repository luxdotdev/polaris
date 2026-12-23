import { describe, expect, test } from "bun:test";
import { Predicate } from "effect";
import { forEveryCombination } from "@polaris/view-state/testing";
import type { DiffFile } from "../../model/diff.ts";
import type { DiffState } from "../../turnDiff.ts";
import { type HeldDiff, railChangesOf, RailChangesView } from "./changesView.ts";

const file = (path: string): DiffFile => ({
  path,
  oldPath: null,
  status: "modified",
  added: 1,
  removed: 0,
  binary: false,
  hunks: [],
});

const LIVE_FILES = [file("live.ts")];

const HELD_FILES = [file("held.ts")];

const LIVE: ReadonlyArray<DiffState> = [
  { kind: "loading" },
  { kind: "ready", files: [], others: null },
  { kind: "ready", files: LIVE_FILES, others: null },
  { kind: "too-large", bytes: 9_000_000 },
  { kind: "error", code: "Unavailable", message: "The host stopped answering" },
];

const HELD: ReadonlyArray<HeldDiff> = [
  null,
  { kind: "ready", files: [], others: null },
  { kind: "ready", files: HELD_FILES, others: null },
  { kind: "too-large", bytes: 9_000_000 },
];

const DOMAINS = { live: LIVE, held: HELD, noTurns: [false, true] };

describe("the rail's Changes block, over every diff, held answer and Turn count", () => {
  test("a failure never reads as empty: No changes yet shows exactly when a settled answer said so, or before a Turn", () => {
    forEveryCombination(DOMAINS, (input) => {
      const latest =
        input.live.kind === "loading" || input.live.kind === "error" ? input.held : input.live;

      const saidEmpty = latest?.kind === "ready" && latest.files.length === 0;

      expect(Predicate.isTagged(railChangesOf(input), "NoChanges")).toBe(
        input.noTurns || saidEmpty
      );
    });
  });

  test("files show exactly when the live answer, or for a refetch the held one, lists some", () => {
    forEveryCombination(DOMAINS, (input) => {
      const view = railChangesOf(input);
      const refetch = input.live.kind === "loading" || input.live.kind === "error";
      const listed = refetch ? input.held : input.live;
      const files = listed?.kind === "ready" ? listed.files : [];

      const expected: RailChangesView | null =
        input.noTurns || files.length === 0 ? null : RailChangesView.Files({ files });

      if (expected === null) expect(Predicate.isTagged(view, "Files")).toBe(false);
      else expect(view).toEqual(expected);
    });
  });

  test("Unavailable shows exactly when the diff failed and nothing was held for this scope", () => {
    forEveryCombination(DOMAINS, (input) => {
      expect(Predicate.isTagged(railChangesOf(input), "Unavailable")).toBe(
        !input.noTurns && input.live.kind === "error" && input.held === null
      );
    });
  });

  test("Too many changes shows exactly when the answer listed, live or held for a refetch, was too large", () => {
    forEveryCombination(DOMAINS, (input) => {
      const refetch = input.live.kind === "loading" || input.live.kind === "error";
      const listed = refetch ? input.held : input.live;

      expect(Predicate.isTagged(railChangesOf(input), "TooMany")).toBe(
        !input.noTurns && listed?.kind === "too-large"
      );
    });
  });

  test("it loads exactly while the first answer for a session with Turns is on its way", () => {
    forEveryCombination(DOMAINS, (input) => {
      expect(Predicate.isTagged(railChangesOf(input), "Loading")).toBe(
        !input.noTurns && input.live.kind === "loading" && input.held === null
      );
    });
  });
});
