import { walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import type { ComposedDiff } from "../data/compose.ts";
import { withDeadline } from "../data/useDiff.ts";
import {
  diffReadMachine,
  type DiffReadSnapshot,
  diffViewOf,
  type ReadDiff,
  type ReadEvent,
} from "./read.ts";

const composed = (key: string, fallback: ComposedDiff["fallback"]): ComposedDiff => ({
  // SAFETY: the machine reads only `mode` and `fallback`, and the key beside it.
  diff: { cacheKey: key } as ComposedDiff["diff"],
  emphasis: [],
  inserted: [],
  mode: "line",
  spacingOnly: false,
  fallback,
});

const ready = (key: string, fallback: ComposedDiff["fallback"] = null): ReadDiff => ({
  kind: "ready",
  key,
  composed: composed(key, fallback),
});

const EVENTS: ReadonlyArray<ReadEvent> = [
  { type: "early", diff: ready("a", "pending") },
  { type: "loaded", diff: ready("a") },
  { type: "loaded", diff: ready("b") },
  { type: "loaded", diff: { kind: "binary" } },
  { type: "failed", message: "link dropped" },
];

const walk = walkMachine(diffReadMachine, { events: EVENTS });

const shows = (s: DiffReadSnapshot, connected: boolean) => diffViewOf(s, connected).kind;

describe("a diff tab's read (04-9), over every reachable state", () => {
  test("a failed read replaces nothing shown, and a token match that failed keeps the line diff", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (event.type !== "failed" || state.context.diff === null) continue;

      expect(nextState.context.diff?.kind).toBe(state.context.diff.kind);

      if (nextState.context.diff?.kind === "ready")
        expect(nextState.context.diff.composed.fallback).not.toBe("pending");
    }
  });

  test("the early line diff shows only where nothing is shown yet", () => {
    for (const { state, event, nextState } of walk.edges)
      if (event.type === "early")
        expect(nextState.context.diff !== state.context.diff).toBe(state.context.diff === null);
  });

  test("away shows exactly when the Host is away and nothing read is kept", () => {
    for (const { nextState } of walk.edges)
      for (const connected of [true, false])
        expect(shows(nextState, connected) === "away").toBe(
          !connected && nextState.context.diff === null
        );
  });

  test("a read of the same content keeps the shown object, so the diff doesn't redraw", () => {
    for (const { state, event, nextState } of walk.edges)
      if (
        event.type === "loaded" &&
        state.context.diff?.kind === "ready" &&
        event.diff.kind === "ready"
      )
        expect(nextState.context.diff === state.context.diff).toBe(
          state.context.diff.key === event.diff.key &&
            state.context.diff.composed.fallback === event.diff.composed.fallback
        );
  });
});

describe("the token match's deadline", () => {
  test("a match that never answers gives way to the fallback", async () => {
    expect(await withDeadline(new Promise<string>(() => undefined), 5, "line")).toBe("line");
    expect(await withDeadline(Promise.resolve("tokens"), 50, "line")).toBe("tokens");
  });
});
