import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { type SignIn, type SignInEvent, signIns } from "./signIns.tsx";

const at = (harness: string, hostKey: string, argv: string): SignIn => ({
  harness,
  name: harness,
  hostKey,
  hostLabel: hostKey,
  argv: [argv],
});

// Two Harnesses on one Host and one on another; the second argv is a later probe's.
const EVENTS: ReadonlyArray<SignInEvent> = [
  { type: "open", signIn: at("claude", "vm", "first") },
  { type: "open", signIn: at("claude", "vm", "later") },
  { type: "open", signIn: at("codex", "vm", "first") },
  { type: "open", signIn: at("claude", "pi", "first") },
  { type: "close", key: "claude@vm" },
  { type: "close", key: "claude@pi" },
];

/** The test's own key, so a wrong `signInKey` can't hide behind itself. */
const keyOf = (e: SignInEvent) =>
  e.type === "open" ? `${e.signIn.harness}@${e.signIn.hostKey}` : e.key;

test("a sign-in is open exactly when its last event was a click, with the command of the first click", () => {
  forEveryCombination({ a: EVENTS, b: EVENTS, c: EVENTS, d: EVENTS }, ({ a, b, c, d }) => {
    const events = [a, b, c, d];
    const open = events.reduce(signIns, []);

    for (const key of ["claude@vm", "codex@vm", "claude@pi"]) {
      const last = events.findLast((e) => keyOf(e) === key);
      const shown = open.filter((s) => `${s.harness}@${s.hostKey}` === key);

      expect(shown.length).toBe(last?.type === "open" ? 1 : 0);

      if (shown.length === 0) continue;

      // The run started by the click that opened it, never swapped by a later one.
      const since = events.slice(
        events.findLastIndex((e) => e.type === "close" && e.key === key) + 1
      );

      const first = since.find((e) => keyOf(e) === key);

      expect(shown[0]?.argv).toEqual(first?.type === "open" ? first.signIn.argv : []);
    }
  });
});
