/**
 * ⌘⇧F, find in the Workspace (spec §1): text search over `files.grep` in the same place ⌘P
 * searches, matches grouped by file with the match lit, Match case and Regex toggles (⌥C, ⌥R),
 * and ↵ opening the match in the editor at its line and column.
 */
import {
  CommandDialog,
  CommandEmpty,
  CommandFooter,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  cn,
} from "@polaris/ui";
import { Equal } from "effect";
import { askAnswer, askFor, askStart, type Outcome } from "@polaris/view-state";
import { type KeyboardEvent, type ReactNode, useEffect, useState } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { spelledAs } from "../../routes/editor.ts";
import { useCommands } from "../../shell/hooks.ts";
import { polaris } from "../bridge.ts";
import { useOpenInEditor } from "../editor-links/index.ts";
import { relativeTo } from "./model.ts";
import { type Scope, useFinderScope } from "./scope.ts";
import {
  groupHits,
  type MatchRow,
  resultsLabel,
  ROW_CHARS,
  type SearchOptions,
} from "./searchModel.ts";
import {
  type GrepAnswer,
  type GrepAsk,
  type GrepQuery,
  SearchView,
  searchLine,
  searchViewOf,
} from "./views.ts";
import { shortcutLabel } from "../../../shared/chord.ts";
import { FIELD_CHORDS } from "../../../shared/keymap.ts";

const LIMIT = 300;

/** Long enough that typing doesn't grep every keystroke; short enough to feel live. */
const SETTLE_MS = 150;

const searchStore = createStore<{ readonly open: boolean; readonly initial: string }>(() => ({
  open: false,
  initial: "",
}));

/** Opens ⌘⇧F, optionally searching for `initial` (the preview's scene). */
export const openWorkspaceSearch = (initial = "") => searchStore.setState({ open: true, initial });

const close = () => searchStore.setState({ open: false, initial: "" });

/** The view for the pattern and toggles set now; an answer to any other never lands (04-4). */
const useGrep = (scope: Scope, options: SearchOptions): SearchView => {
  const { pattern, regex, caseSensitive } = options;
  const query: GrepQuery = { hostKey: scope.hostKey, root: scope.root, ...options };
  const [ask, setAsk] = useState<GrepAsk>(() => askStart(query));

  // Every input is its own try, the cleared field too, so retyping a pattern never shows its last answer.
  if (!Equal.equals(ask.ask.input, query)) setAsk(askFor(ask, query));

  useEffect(() => {
    if (pattern.trim() === "") return undefined;

    const asked: GrepQuery = {
      hostKey: scope.hostKey,
      root: scope.root,
      pattern,
      regex,
      caseSensitive,
    };

    let current = true;

    const land = (outcome: Outcome<GrepAnswer, string>) =>
      setAsk((s) => {
        const mine = askFor(s, asked);

        return askAnswer(mine, mine.ask, outcome);
      });

    const timer = setTimeout(() => {
      void polaris()
        .request("files.grep", {
          hostKey: asked.hostKey,
          root: asked.root,
          pattern,
          regex,
          caseSensitive,
          limit: LIMIT,
        })
        .then((result) => {
          if (!current) return;

          if (!result.ok) {
            land({ ok: false, error: result.error.message });

            return;
          }

          const relative = (path: string) => relativeTo(scope.root, spelledAs(scope.root, path));

          land({
            ok: true,
            value: {
              files: groupHits(result.value, { pattern, regex, caseSensitive }, relative),
              limited: result.value.length >= LIMIT,
            },
          });
        });
    }, SETTLE_MS);

    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [scope.hostKey, scope.root, pattern, regex, caseSensitive]);

  return searchViewOf(query, ask);
};

/** The line around its match, the match lit (Starlight is never used for this; text-strong is). */
const Snippet = ({ row }: { readonly row: MatchRow }) => {
  const { text, match } = row;

  if (match === null) return <span className="truncate">{text.trim().slice(0, ROW_CHARS)}</span>;
  const start = Math.max(0, match.from - 40);
  const lead = text.slice(start, match.from).trimStart();

  return (
    <span className="truncate whitespace-pre">
      {start > 0 ? "…" : ""}
      {lead}
      <mark className="bg-fill-selected text-text-strong rounded-[3px]">
        {text.slice(match.from, match.to)}
      </mark>
      {text.slice(match.to, match.to + ROW_CHARS)}
    </span>
  );
};

const Toggle = ({
  on,
  label,
  onToggle,
  children,
}: {
  readonly on: boolean;
  readonly label: string;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) => (
  <button
    type="button"
    aria-pressed={on}
    aria-label={label}
    title={label}
    onClick={onToggle}
    className={cn(
      "rounded-control h-6 min-w-6 cursor-default px-1.5 font-mono text-[12px]",
      on ? "bg-fill-selected text-text-strong" : "text-text-subtle hover:bg-fill-hover"
    )}
  >
    {children}
  </button>
);

export const WorkspaceSearchResults = ({
  scope,
  initial,
}: {
  readonly scope: Scope;
  readonly initial: string;
}) => {
  const [pattern, setPattern] = useState(initial);
  const [regex, setRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const view = useGrep(scope, { pattern, regex, caseSensitive });
  const open = useOpenInEditor();

  const pick = (path: string, row: MatchRow) => {
    close();
    open({
      hostKey: scope.hostKey,
      root: scope.root,
      workspaceId: scope.workspaceId,
      path,
      line: row.line,
      column: row.column,
    });
  };

  // ⌥C and ⌥R toggle Match case and Regex without leaving the field.
  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.altKey) return;

    if (event.code === "KeyC") setCaseSensitive((v) => !v);
    else if (event.code === "KeyR") setRegex((v) => !v);
    else return;
    event.preventDefault();
  };

  const files = SearchView.$is("Matches")(view) ? view.files : [];

  return (
    <div onKeyDownCapture={onKeyDown} className="contents">
      <CommandInput
        value={pattern}
        onValueChange={setPattern}
        placeholder={`Find in ${scope.name}`}
        aria-label="Find in workspace"
        data-testid="search-input"
        hint={
          <span className="flex items-center gap-1">
            <Toggle
              on={caseSensitive}
              label={`Match case (${shortcutLabel(FIELD_CHORDS.matchCase)})`}
              onToggle={() => setCaseSensitive((v) => !v)}
            >
              Aa
            </Toggle>
            <Toggle
              on={regex}
              label={`Regex (${shortcutLabel(FIELD_CHORDS.regex)})`}
              onToggle={() => setRegex((v) => !v)}
            >
              .*
            </Toggle>
          </span>
        }
      />
      <CommandList aria-label="Matches">
        <CommandEmpty>{searchLine(view, scope.name)}</CommandEmpty>
        {files.map((file) => (
          <CommandGroup key={file.path} heading={file.path}>
            {file.rows.map((row) => (
              <CommandItem
                key={`${file.path}:${row.line}`}
                value={`${file.path}:${row.line}`}
                data-testid="search-match"
                leading={
                  <span className="text-text-subtle tabular w-8 shrink-0 text-right font-mono text-[12px]">
                    {row.line}
                  </span>
                }
                onSelect={() => pick(file.path, row)}
              >
                <span className="text-code-inline font-mono">
                  <Snippet row={row} />
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
      <CommandFooter>
        <span>↑↓ Move</span>
        <span>↵ Open</span>
        <span className="flex-1" />
        {SearchView.$is("Matches")(view) ? (
          <span data-testid="search-count">{resultsLabel(view.files, view.limited)}</span>
        ) : null}
        <span>esc</span>
      </CommandFooter>
    </div>
  );
};

/** Mounted once by the shell; owns `editor.findInWorkspace` (⌘⇧F). */
export const WorkspaceSearch = () => {
  const { open, initial } = useStore(searchStore, (s) => s);
  const scope = useFinderScope();
  const commands = useCommands();

  useEffect(() => {
    return commands.register({
      "editor.findInWorkspace": {
        run: () => openWorkspaceSearch(),
        enabled: () => scope !== null,
      },
    });
  }, [commands, scope]);

  if (!open || scope === null) return null;

  return (
    <CommandDialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      shouldFilter={false}
      title="Find in workspace"
      description={`Find text in ${scope.name}`}
    >
      <WorkspaceSearchResults scope={scope} initial={initial} />
    </CommandDialog>
  );
};
