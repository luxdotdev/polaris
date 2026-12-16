/**
 * ⌘P from anywhere (spec §5): a fuzzy file finder over `files.searchPaths` in the selected
 * Workspace (or the selected session's Worktree), on that Workspace's Host. Recent files
 * first while the query is empty; `name:42` opens at line 42. Picking opens in Edit.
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
import { Equal } from "effect";
import { askAnswer, askFor, askStart } from "@polaris/view-state";
import { useEffect, useState } from "react";
import { useCommands } from "../../shell/hooks.ts";
import { polaris } from "../bridge.ts";
import { spelledAs } from "../../routes/editor.ts";
import { useOpenInEditor } from "../editor-links/index.ts";
import { type Scope, useFinderScope } from "./scope.ts";
import {
  matchingRecent,
  parseQuery,
  relativeTo,
  RESULT_LIMIT,
  rowOf,
  type FinderRow,
} from "./model.ts";
import { FinderView, finderLine, finderViewOf, type PathAsk, type PathQuery } from "./views.ts";
import { closeFileFinder, openFileFinder, useFinder, useRecent } from "./store.ts";

/** The view for what is typed now; an answer to other text never lands (04-3). */
const useSearch = (scope: Scope, text: string): FinderView => {
  const query: PathQuery = { hostKey: scope.hostKey, root: scope.root, text };
  const [ask, setAsk] = useState<PathAsk>(() => askStart(query));

  // Every input is its own try, the cleared field too, so retyping text never shows its last answer.
  if (!Equal.equals(ask.ask.input, query)) setAsk(askFor(ask, query));

  useEffect(() => {
    if (text === "") return undefined;
    const asked: PathQuery = { hostKey: scope.hostKey, root: scope.root, text };
    let current = true;

    void polaris()
      .request("files.searchPaths", {
        hostKey: asked.hostKey,
        root: asked.root,
        query: text,
        limit: RESULT_LIMIT,
      })
      .then((result) => {
        if (!current) return;

        setAsk((s) => {
          const mine = askFor(s, asked);

          return askAnswer(
            mine,
            mine.ask,
            result.ok
              ? { ok: true, value: result.value.map((hit) => hit.path) }
              : { ok: false, error: result.error.message }
          );
        });
      });

    return () => {
      current = false;
    };
  }, [scope.hostKey, scope.root, text]);

  return finderViewOf(query, ask);
};

const Row = ({ row, onPick }: { readonly row: FinderRow; readonly onPick: () => void }) => (
  <CommandItem
    value={row.path}
    data-testid="finder-item"
    detail={row.folder === "" ? undefined : row.folder}
    onSelect={onPick}
  >
    {row.name}
  </CommandItem>
);

export const FileFinderResults = ({
  scope,
  initialQuery,
}: {
  readonly scope: Scope;
  readonly initialQuery: string;
}) => {
  const [raw, setRaw] = useState(initialQuery);
  const query = parseQuery(raw);
  const view = useSearch(scope, query.text);
  const recent = useRecent(scope.hostKey, scope.workspaceId);
  const open = useOpenInEditor();

  const near = (path: string) => relativeTo(scope.root, spelledAs(scope.root, path));
  const recentRows = matchingRecent(recent.map(near), query.text).map(rowOf);

  const shownRecent = new Set(recentRows.map((r) => r.path));

  const hits = FinderView.$is("Hits")(view)
    ? view.paths.map((p) => rowOf(near(p))).filter((r) => !shownRecent.has(r.path))
    : [];

  const pick = (row: FinderRow) => {
    closeFileFinder();
    open({
      hostKey: scope.hostKey,
      root: scope.root,
      workspaceId: scope.workspaceId,
      path: row.path,
      line: query.line,
      column: query.column,
    });
  };

  return (
    <>
      <CommandInput
        value={raw}
        onValueChange={setRaw}
        placeholder={`Go to a file in ${scope.name}`}
        aria-label="Go to file"
        data-testid="finder-input"
      />
      <CommandList aria-label="Files">
        <CommandEmpty>{finderLine(view)}</CommandEmpty>
        {recentRows.length === 0 ? null : (
          <CommandGroup heading="Recent">
            {recentRows.map((row) => (
              <Row key={row.path} row={row} onPick={() => pick(row)} />
            ))}
          </CommandGroup>
        )}
        {hits.length === 0 ? null : (
          <CommandGroup heading="Files">
            {hits.map((row) => (
              <Row key={row.path} row={row} onPick={() => pick(row)} />
            ))}
          </CommandGroup>
        )}
      </CommandList>
      <CommandFooter>
        <span>↑↓ Move</span>
        <span>↵ Open</span>
        <span>name:42 Go to line</span>
        <span className="flex-1" />
        <span>esc</span>
      </CommandFooter>
    </>
  );
};

/** Mounted once by the shell; owns the `editor.findFile` command (⌘P). */
export const FileFinder = () => {
  const { open, initialQuery } = useFinder();
  const scope = useFinderScope();
  const commands = useCommands();

  useEffect(() => {
    return commands.register({
      "editor.findFile": { run: () => openFileFinder(), enabled: () => scope !== null },
    });
  }, [commands, scope]);

  if (!open || scope === null) return null;

  return (
    <CommandDialog
      open
      onOpenChange={(next) => {
        if (!next) closeFileFinder();
      }}
      shouldFilter={false}
      title="Go to file"
      description={`Go to a file in ${scope.name}`}
    >
      <FileFinderResults scope={scope} initialQuery={initialQuery} />
    </CommandDialog>
  );
};
