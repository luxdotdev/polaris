import { askAnswer, askFor, askStart } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { Predicate } from "effect";
import { expect, test } from "bun:test";
import type { LanguageRow } from "../lsp/state.ts";
import { type SymbolAsk, type SymbolsView, symbolsLine, symbolsViewOf } from "./symbols.ts";

const ROWS: readonly LanguageRow[] = [{ label: "LanguageQueries", detail: "TypeScript" }];

/** The ask as it stands after each history, for the name it was last asked for. */
const asked = (name: string, reply: "none" | "rows" | "empty" | "failed"): SymbolAsk => {
  const state = askFor(askStart<string, readonly LanguageRow[], "failed">(""), name);

  if (reply === "none") return state;

  return askAnswer(
    state,
    state.ask,
    reply === "failed"
      ? { ok: false, error: "failed" }
      : { ok: true, value: reply === "rows" ? ROWS : [] }
  );
};

const DOMAIN = {
  query: ["", "Que", "Quer"],
  wired: [false, true],
  askedFor: ["Que", "Quer"],
  reply: ["none", "rows", "empty", "failed"],
} as const;

test("the symbol search shows each state exactly when its inputs say so", () => {
  forEveryCombination(DOMAIN, ({ query, wired, askedFor, reply }) => {
    const view = symbolsViewOf({ query, wired, ask: asked(askedFor, reply) });
    const forThisName = askedFor === query;
    const is = (tag: SymbolsView["_tag"]) => Predicate.isTagged(view, tag);

    expect(is("Hint")).toBe(query === "");
    expect(is("Unavailable")).toBe(query !== "" && !wired);
    // Rows show only for the name typed now, so Enter never opens another name's symbol.
    expect(is("Results")).toBe(query !== "" && wired && forThisName && reply === "rows");
    expect(is("NoMatch")).toBe(query !== "" && wired && forThisName && reply === "empty");
    expect(is("Failed")).toBe(query !== "" && wired && forThisName && reply === "failed");
    expect(is("Searching")).toBe(query !== "" && wired && (!forThisName || reply === "none"));
    // Only Results has no line, and only the empty field asks for a name.
    expect(symbolsLine(view) === null).toBe(is("Results"));
    expect(symbolsLine(view) === "Type a symbol's name").toBe(query === "");
  });
});
