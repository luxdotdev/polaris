import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import {
  type ArchiveEvent,
  archiveMachine,
  archiveViewOf,
  type ArchiveSnapshot,
  createArchiveStore,
} from "./archiveMachine.ts";

const TOKENS = [1, 2];

const EVENTS: ReadonlyArray<ArchiveEvent> = TOKENS.flatMap((token): ReadonlyArray<ArchiveEvent> => [
  { type: "read", token },
  { type: "answer", token, afterDays: 7 },
  { type: "answer", token, afterDays: null },
  { type: "fail", token, message: "Timed out" },
  { type: "save", token, afterDays: 14 },
  { type: "saved", token },
  { type: "refused", token },
]);

const walk = walkMachine(archiveMachine, { events: EVENTS });

/** The replies each waiting state takes. */
const AWAITED = {
  reading: ["answer", "fail"],
  saving: ["saved", "refused"],
  unread: [],
  ready: [],
  failed: [],
} as const satisfies Record<ArchiveSnapshot["value"], ReadonlyArray<ArchiveEvent["type"]>>;

const REPLIES = new Set<ArchiveEvent["type"]>([...AWAITED.reading, ...AWAITED.saving]);

describe("archiveMachine graph walk (13-6)", () => {
  test("walks every state, a refused read and a save over a pending read included", () => {
    const values = new Set(walk.states.map((s) => s.value));

    expect([...values].toSorted()).toEqual(["failed", "reading", "ready", "saving", "unread"]);
    expect(walk.states.some((s) => s.value === "saving" && s.context.held === undefined)).toBe(
      false
    );
  });

  test("a reply lands exactly when it answers the newest read or save", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (!REPLIES.has(event.type)) continue;

      const awaited = AWAITED[state.value].some((type) => type === event.type);

      if (awaited && event.token === state.context.token)
        expect(nextState.value).toBe(event.type === "fail" ? "failed" : "ready");
      else expect(nextState).toBe(state);
    }
  });

  test("a read's answer never lands over a save made after it", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (state.value === "saving" && event.type === "answer")
        expect(nextState.context.shown).toBe(state.context.shown);
    }
  });

  test("a refused save shows what the Host holds again, and asks it to be read", () => {
    for (const { state, event, nextState, actions } of walk.edges) {
      const refusedNow = event.type === "refused" && nextState !== state;
      const savedNow = event.type === "saved" && nextState !== state;

      if (refusedNow) expect(nextState.context.shown).toBe(state.context.held);
      expect(actions.length > 0).toBe(refusedNow || (savedNow && state.context.reread));
    }
  });

  test("a read asked while saving waits for the save, then is asked for exactly once", () => {
    for (const { state, event, nextState } of walk.edges) {
      if (state.value !== "saving" || event.type !== "read") continue;

      expect(nextState.value).toBe("saving");
      expect(nextState.context.token).toBe(state.context.token);
      expect(nextState.context.reread).toBe(true);
    }

    for (const s of walk.states) if (s.value !== "saving") expect(s.context.reread).toBe(false);
  });
});

const snapshot = (
  value: "unread" | "reading" | "ready" | "saving" | "failed",
  shown: number | null | undefined
): ArchiveSnapshot =>
  archiveMachine.resolveState({
    value,
    context: {
      token: 1,
      shown,
      held: shown,
      failure: value === "failed" ? "Timed out" : null,
      reread: false,
    },
  });

describe("archiveViewOf (13-6)", () => {
  test("Offline exactly when away, Failed exactly when a read failed, Loading exactly with nothing to show", () => {
    forEveryCombination(
      {
        value: ["unread", "reading", "ready", "saving", "failed"] as const,
        shown: [undefined, null, 7],
        connected: [true, false],
      },
      ({ value, shown, connected }) => {
        const tag = archiveViewOf(snapshot(value, shown), connected)._tag;

        expect(tag === "Offline").toBe(!connected);
        expect(tag === "Failed").toBe(connected && value === "failed");
        expect(tag === "Loading").toBe(connected && value !== "failed" && shown === undefined);
        expect(tag === "Value").toBe(connected && value !== "failed" && shown !== undefined);
      }
    );
  });
});

describe("a client that throws before it answers (13-6)", () => {
  test("a read fails with its message, never left reading", async () => {
    const store = createArchiveStore(() => {
      throw new Error("No bridge");
    });

    await store.read("alpha");

    expect([store.get("alpha").value, store.get("alpha").context.failure]).toEqual([
      "failed",
      "No bridge",
    ]);
  });

  test("a save is refused with its message, never left saving", async () => {
    const store = createArchiveStore(() => ({
      read: () => Promise.resolve({ ok: true, value: { afterDays: 7 } }),
      save: () => {
        throw new Error("No bridge");
      },
    }));

    await store.read("alpha");
    const refusal = await store.save("alpha", 14);

    expect(refusal).toEqual({ code: "Unknown", message: "No bridge" });
    expect(store.get("alpha").value).not.toBe("saving");
  });
});
