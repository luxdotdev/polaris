import { askAnswer, askFor, askStart, type AskState } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { Predicate } from "effect";
import { expect, test } from "bun:test";
import {
  finderLine,
  finderViewOf,
  type GrepAnswer,
  type GrepQuery,
  type PathQuery,
  searchLine,
  searchViewOf,
} from "./views.ts";

type Reply = "none" | "hits" | "empty" | "failed";

/** The ask after one history: asked for `input`, then answered as `reply`. */
const asked = <I, A>(blank: I, input: I, reply: Reply, hit: A, none: A) => {
  const state = askFor(askStart<I, A, string>(blank), input);

  if (reply === "none") return state;

  return askAnswer(
    state,
    state.ask,
    reply === "failed"
      ? { ok: false, error: "Can't search studio" }
      : { ok: true, value: reply === "hits" ? hit : none }
  );
};

const place = (text: string): PathQuery => ({ hostKey: "studio", root: "/code/atlas", text });

test("Go to file shows each state exactly when the ask for the typed text says so", () => {
  forEveryCombination(
    {
      typed: ["", "ap", "app"],
      askedFor: ["ap", "app"],
      askedRoot: ["/code/atlas", "/code/other"],
      reply: ["none", "hits", "empty", "failed"] satisfies Reply[],
    },
    ({ typed, askedFor, askedRoot, reply }) => {
      const ask: AskState<PathQuery, ReadonlyArray<string>, string> = asked(
        place(""),
        { ...place(askedFor), root: askedRoot },
        reply,
        ["/code/atlas/src/app.ts"],
        []
      );

      const view = finderViewOf(place(typed), ask);
      const mine = typed !== "" && askedFor === typed && askedRoot === "/code/atlas";
      const is = (tag: typeof view._tag) => Predicate.isTagged(view, tag);

      expect(is("Recent")).toBe(typed === "");
      // Hits and failures show only for the text and place asked, never another's.
      expect(is("Hits")).toBe(mine && (reply === "hits" || reply === "empty"));
      expect(is("Failed")).toBe(mine && reply === "failed");
      expect(is("Searching")).toBe(typed !== "" && (!mine || reply === "none"));
      expect(finderLine(view) === "No files match").toBe(is("Hits"));
      expect(finderLine(view) === "No recent files").toBe(typed === "");
    }
  );
});

const grep = (pattern: string, regex: boolean, caseSensitive = false): GrepQuery => ({
  hostKey: "studio",
  root: "/code/atlas",
  pattern,
  regex,
  caseSensitive,
});

const FOUND: GrepAnswer = { files: [{ path: "src/a.ts", rows: [] }], limited: false };

test("Find in workspace shows each state exactly when the ask for the pattern and toggles says so", () => {
  forEveryCombination(
    {
      typed: ["", "  ", "foo", "food"],
      regex: [false, true],
      askedFor: ["foo", "food"],
      askedRegex: [false, true],
      reply: ["none", "hits", "empty", "failed"] satisfies Reply[],
    },
    ({ typed, regex, askedFor, askedRegex, reply }) => {
      const ask = asked(grep("", false), grep(askedFor, askedRegex), reply, FOUND, {
        files: [],
        limited: false,
      });

      const view = searchViewOf(grep(typed, regex), ask);
      const blank = typed.trim() === "";
      const mine = !blank && askedFor === typed && askedRegex === regex;
      const is = (tag: typeof view._tag) => Predicate.isTagged(view, tag);

      expect(is("Hint")).toBe(blank);
      expect(is("Matches")).toBe(mine && (reply === "hits" || reply === "empty"));
      expect(is("Failed")).toBe(mine && reply === "failed");
      expect(is("Searching")).toBe(!blank && (!mine || reply === "none"));
      expect(searchLine(view, "atlas") === "No matches").toBe(is("Matches"));
      expect(searchLine(view, "atlas") === "Text in atlas").toBe(blank);
    }
  );
});
