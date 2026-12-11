/**
 * Go to symbol in workspace (⌘T): the dialog card, asking the open file's language
 * servers as you type. ↵ opens the symbol.
 */
import {
  CommandDialog,
  CommandEmpty,
  CommandFooter,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@polaris/ui";
import { askAgain, askAnswer, askFor, askStart, type Outcome } from "@polaris/view-state";
import { useEffect, useState } from "react";
import type { LanguageRow } from "../lsp/state.ts";
import type { LanguageQueries } from "../lsp/queries.ts";
import { editorLanguageQueries } from "../runtime/app.ts";
import { viewOf } from "../runtime/buffers.ts";
import { closeSymbolSearch, useSymbolSearch } from "./store.ts";
import { type SymbolAsk, SymbolsView, symbolsLine, symbolsViewOf } from "./symbols.ts";

const where = (row: LanguageRow) => {
  const file = row.uri === undefined ? "" : decodeURI(row.uri.split("/").pop() ?? "");

  return row.range === undefined ? file : `${file}:${row.range.start.line + 1}`;
};

type Symbols = Pick<LanguageQueries, "lookup" | "navigate">;

const useSymbols = (queries: Symbols | null, key: string, typed: string): SymbolsView => {
  const query = typed.trim();
  const [ask, setAsk] = useState<SymbolAsk>(() => askStart(query));

  useEffect(() => {
    // Every search is a new try, so a retry of the same name reads Searching, not its last answer.
    setAsk((s) => askAgain(askFor(s, query), { keep: "none" }));

    if (query === "" || queries === null) return;
    const controller = new AbortController();

    // Aborted on a new name or file, so a reply that lands is for this name's current try.
    const land = (outcome: Outcome<readonly LanguageRow[], "failed">) => {
      if (controller.signal.aborted) return;

      setAsk((s) => {
        const mine = askFor(s, query);

        return askAnswer(mine, mine.ask, outcome);
      });
    };

    const timer = setTimeout(() => {
      queries.lookup(key, "workspaceSymbols", query, controller.signal).then(
        (found) => land({ ok: true, value: found.slice(0, 200) }),
        () => land({ ok: false, error: "failed" })
      );
    }, 150);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [queries, key, query]);

  return symbolsViewOf({ query, wired: queries !== null, ask });
};

/** The field and its results; the dialog wraps them (exported for tests). */
export const SymbolResults = ({
  fileKey,
  queries,
}: {
  readonly fileKey: string;
  readonly queries: Symbols | null;
}) => {
  const [query, setQuery] = useState("");
  const view = useSymbols(queries, fileKey, query);
  const rows = SymbolsView.$is("Results")(view) ? view.rows : [];
  const line = symbolsLine(view);

  const pick = (row: LanguageRow) => {
    closeSymbolSearch();
    void queries?.navigate(fileKey, row).then(() => viewOf(fileKey)?.focus());
  };

  return (
    <>
      <CommandInput
        value={query}
        onValueChange={setQuery}
        placeholder="Go to symbol in workspace"
        aria-label="Symbol name"
      />
      <CommandList aria-label="Symbols">
        {line === null ? null : <CommandEmpty>{line}</CommandEmpty>}
        {rows.length === 0 ? null : (
          <CommandGroup heading="Symbols">
            {rows.map((row, index) => (
              <CommandItem
                key={`${index}:${row.label}`}
                value={`${index}:${row.label}`}
                data-testid="symbol-item"
                detail={row.detail}
                meta={where(row)}
                onSelect={() => pick(row)}
              >
                {row.label}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
      <CommandFooter>
        <span>↑↓ Move</span>
        <span>↵ Open</span>
        <span className="flex-1" />
        <span>esc</span>
      </CommandFooter>
    </>
  );
};

export const SymbolSearch = ({ queries }: { readonly queries?: Symbols }) => {
  const key = useSymbolSearch();

  if (key === null) return null;

  return (
    <CommandDialog
      open
      onOpenChange={(next) => {
        if (!next) closeSymbolSearch();
      }}
      shouldFilter={false}
      title="Go to symbol in workspace"
      description="Find a symbol in this workspace by name"
    >
      <SymbolResults fileKey={key} queries={queries ?? editorLanguageQueries} />
    </CommandDialog>
  );
};
