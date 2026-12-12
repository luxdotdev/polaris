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
  { type: "start" },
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

  test("every state, the first included, shows one body: what was read, away, reading or the failure", () => {
    const seen = new Set<string>();

    for (const state of walk.states)
      for (const connected of [true, false]) {
        const { diff, message } = state.context;
        const kind = shows(state, connected);
        seen.add(kind);

        if (diff !== null) expect(kind).toBe(diff.kind);
        else if (!connected) expect(kind).toBe("away");
        else expect(kind).toBe(message === null ? "loading" : "error");
      }

    // The walk starts reading, and reaches a failure and a diff.
    expect(walk.states[0]?.value).toBe("reading");
    expect(shows(walk.states[0]!, true)).toBe("loading");
    expect([...seen].sort()).toEqual(["away", "binary", "error", "loading", "ready"]);
  });

  test("a read started again after a failure says it's reading; started over anything else, nothing changes", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (event.type !== "start") continue;

      if (state.value === "failed") expect(shows(nextState, true)).toBe("loading");
      else expect(nextState).toBe(state);
    }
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
