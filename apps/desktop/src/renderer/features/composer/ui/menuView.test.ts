import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { CommandOption, Menu } from "../model/commands.ts";
import type { MentionRow } from "../model/mentions.ts";
import { type Highlight, mentionQueryOf, menuViewOf, MenuView, ownsKeys } from "./menuView.ts";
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

/**
 * The typed word's query is "ap": answers to it, to one it extends, to one it was backspaced from,
 * and to an unrelated one, each with what the open `@` picker shows for it.
 */
const PICKER: ReadonlyArray<readonly [MentionResults, MenuView["_tag"]]> = [
  [{ query: null, rows: [], failed: null }, "MentionsSearching"],
  [{ query: "ap", rows: ROWS, failed: null }, "Mentions"],
  [{ query: "ap", rows: [], failed: null }, "None"],
  [{ query: "ap", rows: [], failed: "Can't search files" }, "MentionsFailed"],
  [{ query: "a", rows: ROWS, failed: null }, "Mentions"],
  [{ query: "a", rows: [], failed: null }, "MentionsSearching"],
  [{ query: "a", rows: [], failed: "Can't search files" }, "MentionsSearching"],
  [{ query: "app", rows: ROWS, failed: null }, "Mentions"],
  [{ query: "zz", rows: ROWS, failed: null }, "MentionsSearching"],
];

const RESULTS = PICKER.map(([results]) => results);

type Input = { readonly [K in keyof typeof DOMAINS]: (typeof DOMAINS)[K][number] };

const HIGHLIGHTS: ReadonlyArray<Highlight> = [
  { list: "commands", at: 0 },
  { list: "commands", at: 5 },
  { list: "mentions", at: 1 },
  { list: "mentions", at: 9 },
];

const DOMAINS = {
  typed: [
    null,
    { sigil: "/", query: "" },
    { sigil: "$", query: "" },
    { sigil: "@", query: "ap" },
  ] as const,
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
    const open = input.typed !== null && input.typed.sigil !== "@" && !input.dismissed;

    expect(MenuView.$is("CommandsLoading")(menuViewOf(input))).toBe(
      open && input.notice === null && input.menu === null && input.loading && !input.listed
    );
  });
});

/** What a `/` or `$` word shows, first match wins: the notice, the matched list, the loading card. */
const commandsTag = (input: Input): MenuView["_tag"] => {
  if (input.notice !== null) return "Notice";

  if (input.menu !== null) return "Commands";

  return input.loading && !input.listed ? "CommandsLoading" : "None";
};

const pickerTag = (input: Input) =>
  input.mentionsOn ? (PICKER.find(([r]) => r === input.results)?.[1] ?? "None") : "None";

test("exactly one view shows for every input: the notice over the list, the picker per answer", () => {
  const seen = new Set<string>();

  forEveryCombination(DOMAINS, (input) => {
    const view = menuViewOf(input);
    const { typed } = input;
    const open = typed !== null && !input.dismissed;
    const tag = typed?.sigil === "@" ? pickerTag(input) : commandsTag(input);

    seen.add(view._tag);
    expect(view._tag).toBe(open ? tag : "None");

    if (MenuView.$is("Mentions")(view)) {
      expect(view.rows).toBe(input.results.rows);
      expect(view.current).toBe(input.results.query === "ap");
    }

    if (MenuView.$is("MentionsFailed")(view)) expect(view.message).toBe("Can't search files");

    if (MenuView.$is("Notice")(view)) expect(view.notice).toBe(input.notice ?? undefined);

    if (MenuView.$is("Commands")(view)) expect(view.menu).toBe(MENU);
  });
  expect(seen.size).toBe(7);
});

test("the @ query is searched exactly for an open @ word where the picker is on", () => {
  forEveryCombination(DOMAINS, (input) => {
    const on = input.typed?.sigil === "@" && !input.dismissed && input.mentionsOn;

    expect(mentionQueryOf(input)).toBe(on ? "ap" : null);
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
