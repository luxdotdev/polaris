import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { CommandOption, Menu } from "../model/commands.ts";
import type { MentionRow } from "../model/mentions.ts";
import { type Highlight, menuViewOf, MenuView, ownsKeys } from "./menuView.ts";
import type { MentionResults } from "./useMentionPicker.ts";

const option = (name: string): CommandOption => ({
  name,
  sigil: "/",
  description: name,
  argumentHint: null,
  kind: "skill",
  source: "project",
  plugin: null,
  run: "text",
  action: null,
  template: null,
});

const MENU: Menu = {
  sigil: "/",
  query: "",
  options: [option("simplify"), option("compact")],
  more: 0,
  recent: 0,
};

const row = (path: string): MentionRow => ({ kind: "file", path, name: path, parent: "" });

const ROWS = [row("src/app.ts"), row("src/a.ts"), row("README.md")];

/** The typed word's query is "ap": answers to it, to one it extends, and to an unrelated one. */
const RESULTS: ReadonlyArray<MentionResults> = [
  { query: null, rows: [], failed: null },
  { query: "ap", rows: ROWS, failed: null },
  { query: "ap", rows: [], failed: null },
  { query: "ap", rows: [], failed: "Can't search files" },
  { query: "a", rows: ROWS, failed: null },
  { query: "a", rows: [], failed: "Can't search files" },
  { query: "zz", rows: ROWS, failed: null },
];

const HIGHLIGHTS: ReadonlyArray<Highlight> = [
  { list: "commands", at: 0 },
  { list: "commands", at: 5 },
  { list: "mentions", at: 1 },
  { list: "mentions", at: 9 },
];

const DOMAINS = {
  typed: [null, { sigil: "/", query: "" }, { sigil: "@", query: "ap" }] as const,
  dismissed: [false, true],
  mentionsOn: [false, true],
  menu: [null, MENU],
  notice: [null, { message: "Skills need a newer daemon on Mac Studio", action: null }],
  loading: [false, true],
  listed: [false, true],
  results: RESULTS,
  highlight: HIGHLIGHTS,
};

test("something shows exactly when a word esc hasn't closed has something to say", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = menuViewOf(input);
    const { typed } = input;

    const commandsSay =
      input.notice !== null || input.menu !== null || (input.loading && !input.listed);

    const answeredEmpty =
      input.results.query === "ap" &&
      input.results.rows.length === 0 &&
      input.results.failed === null;

    const mentionsSay = input.mentionsOn && !answeredEmpty;

    const says =
      typed !== null && !input.dismissed && (typed.sigil === "@" ? mentionsSay : commandsSay);

    expect(MenuView.$is("None")(view)).toBe(!says);
    // The keys follow what shows: ↵ never sends under a visible card.
    expect(ownsKeys(view)).toBe(!MenuView.$is("None")(view));
  });
});

test("the loading card shows exactly while nothing is listed for an open / word", () => {
  forEveryCombination(DOMAINS, (input) => {
    const open = input.typed?.sigil === "/" && !input.dismissed;

    expect(MenuView.$is("CommandsLoading")(menuViewOf(input))).toBe(
      open && input.notice === null && input.menu === null && input.loading && !input.listed
    );
  });
});

test("the picker lists rows only for this word, marks those of an older query, and fails only for its own", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = menuViewOf(input);
    const { results } = input;
    const ours = results.query === "ap" || results.query === "a";

    if (MenuView.$is("Mentions")(view)) {
      expect(ours).toBe(true);
      expect(view.current).toBe(results.query === "ap");
    }

    expect(MenuView.$is("MentionsFailed")(view)).toBe(
      input.typed?.sigil === "@" &&
        !input.dismissed &&
        input.mentionsOn &&
        results.query === "ap" &&
        results.failed !== null
    );
  });
});

test("a list's highlight starts at its first row unless it was moved in that list", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = menuViewOf(input);
    const { highlight } = input;

    if (MenuView.$is("Commands")(view))
      expect(view.active).toBe(highlight.list === "commands" ? Math.min(highlight.at, 1) : 0);

    if (MenuView.$is("Mentions")(view))
      expect(view.active).toBe(highlight.list === "mentions" ? Math.min(highlight.at, 2) : 0);
  });
});
