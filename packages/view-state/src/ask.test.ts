import { describe, expect, test } from "bun:test";
import type { ConnectionState } from "@polaris/protocol";
import { Option } from "effect";
import {
  askAgain,
  askAnswer,
  askFor,
  askOf,
  askStart,
  type AskState,
  askStep,
  isAsking,
} from "./ask.ts";
import { forEveryCombination } from "./enumerate.testing.ts";
import { feedValue, RefusableView } from "./resource.ts";

// 18-3: Harnesses are asked of one Host on one connection epoch.
interface Check {
  readonly hostId: string;
  readonly epoch: number;
}

type Report = ReadonlyArray<string>;

type State = AskState<Check, Report, string>;

const X: Check = { hostId: "host-x", epoch: 1 };

const Y: Check = { hostId: "host-y", epoch: 1 };

const asked: State = askStart(X);

const ok = (value: Report) => ({ ok: true, value }) as const;

const no = (error: string) => ({ ok: false, error }) as const;

const answeredWith = (state: State, value: Report) => askAnswer(state, state.ask, ok(value));

const failedWith = (state: State, error: string) => askAnswer(state, state.ask, no(error));

/** Every way an ask for X can stand, and what it shows for X while connected (the oracle). */
const HISTORIES = {
  asked: [asked, "Loading"],
  answered: [answeredWith(asked, ["claude"]), "Ready"],
  "answered empty": [answeredWith(asked, []), "Empty"],
  failed: [failedWith(asked, "timeout"), "Failed"],
  refused: [failedWith(asked, "unsupported"), "Refused"],
  "answered, then Check again": [askAgain(answeredWith(asked, ["claude"])), "Ready"],
  "failed, then Check again": [askAgain(failedWith(asked, "timeout")), "Loading"],
  "the try before answers late": [askAnswer(askAgain(asked), asked.ask, ok(["claude"])), "Loading"],
  "another Host's ask answers late": [
    askAnswer(askFor(askStart<Check, Report, string>(Y), X), askStart(Y).ask, ok(["codex"])),
    "Loading",
  ],
} as const satisfies Record<string, readonly [State, string]>;

const CONNECTIONS: ReadonlyArray<ConnectionState | undefined> = [
  "connected",
  "reconnecting",
  "offline",
  undefined,
];

const DOMAINS = {
  // SAFETY: Object.keys of a literal object lists exactly its own keys.
  history: Object.keys(HISTORIES) as ReadonlyArray<keyof typeof HISTORIES>,
  // A copy of X, not X itself: inputs compare by value.
  input: ["x (a copy)", "y"] as const,
  connection: CONNECTIONS,
};

const viewOf = (c: {
  history: keyof typeof HISTORIES;
  input: "x (a copy)" | "y";
  connection: ConnectionState | undefined;
}) =>
  askOf(HISTORIES[c.history][0], c.input === "y" ? Y : { ...X }, c.connection, {
    isEmpty: (report) => report.length === 0,
    isRefusal: (error) => error === "unsupported",
  });

describe("askOf over every history, input and Connection State (18-3, 17-6)", () => {
  test("connected and asked for this input, it shows what the oracle says", () => {
    forEveryCombination(DOMAINS, (c) => {
      if (c.connection !== "connected" || c.input === "y") return;

      expect(viewOf(c)._tag).toBe(HISTORIES[c.history][1]);
    });
  });

  test("an answer asked for another input never shows: Loading while connected, no `last` while away", () => {
    forEveryCombination(DOMAINS, (c) => {
      const view = viewOf(c);
      const other = c.input === "y";

      const shown = RefusableView.$match(view, {
        Loading: () => false,
        Ready: () => true,
        Empty: () => true,
        Failed: () => true,
        Refused: () => true,
        Away: ({ last }) => Option.isSome(last),
      });

      if (other) expect(shown).toBe(false);

      if (other && c.connection === "connected")
        expect(RefusableView.$is("Loading")(view)).toBe(true);
    });
  });

  test("Away exactly when the Host is not connected", () => {
    forEveryCombination(DOMAINS, (c) => {
      expect(RefusableView.$is("Away")(viewOf(c))).toBe(c.connection !== "connected");
    });
  });
});

describe("a reply counts only for its own ask", () => {
  test("X, then Y, then X again: the first X ask's late reply is dropped", () => {
    const first = askStart<Check, Report, string>(X);
    const back = askFor(askFor(first, Y), X);

    expect([
      isAsking(askAnswer(back, first.ask, ok(["claude"]))),
      isAsking(answeredWith(back, ["codex"])),
    ]).toEqual([true, false]);
  });

  test("Check again keeps the last answer on show while asking, and its reply replaces it", () => {
    const again = askAgain(answeredWith(asked, ["claude"]));
    const replaced = answeredWith(again, ["claude", "codex"]);

    expect([
      isAsking(again),
      askOf(again, X, "connected"),
      askOf(replaced, X, "connected")._tag,
      replaced.feed.value,
    ]).toEqual([
      true,
      askOf(answeredWith(asked, ["claude"]), X, "connected"),
      "Ready",
      Option.some(["claude", "codex"]),
    ]);
  });

  test("a watch's items step its feed only while their ask is current (06-7's Retry)", () => {
    const watch = askStart<Check, Report, string>(X);
    const retried = askAgain(watch);
    const stale = askStep(retried, watch.ask, (feed) => feedValue(feed, ["old"]));

    expect([stale, askStep(retried, retried.ask, (f) => feedValue(f, ["new"])).feed.value]).toEqual(
      [retried, Option.some(["new"])]
    );
  });
});
