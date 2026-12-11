/**
 * The Changes tab with `git.write` (Paper 15, 15b): the commit box, then Staged
 * and Changes. Hooks run on the Host; their output streams in under the button.
 */
import { Button, CodeWell, CopyButton, cn } from "@polaris/ui";
import { useState } from "react";
import { saveFile, type TabsView } from "../../index.ts";
import { selectedPath } from "../../diff/index.ts";
import type { Place } from "../data/actions.ts";
import {
  commit,
  deleteForGood,
  discard,
  stage,
  unstage,
  useCommitDraft,
  useCommitRun,
} from "../data/git.ts";
import { CommitNote, type CommitView, commitViewOf } from "../model/commitBox.ts";
import type { CommitRunSnapshot } from "../model/commitRun.ts";
import type { GitFacts } from "../data/store.ts";
import { isUnder } from "../model/paths.ts";
import { allPaths, commitLabel, type StageLists, type StageRow } from "../model/stage.ts";
import { MessageField, WriteFailed } from "./CommitMessage.tsx";
import { ConfirmDelete } from "./ConfirmDelete.tsx";
import { useSeconds } from "./useSeconds.ts";
import { rowKey, type StageSide, StageSection } from "./StageList.tsx";
import { shortcutLabel } from "../../../../../shared/chord.ts";
import { FIELD_CHORDS } from "../../../../../shared/keymap.ts";

export interface GitPanelProps {
  readonly place: Place;
  readonly git: GitFacts;
  /** Staged and Changes, as the explorer's badge counts them. */
  readonly lists: StageLists;
  readonly tabs: TabsView;
  readonly hostLabel: string;
  readonly onOpen: (path: string, pin: boolean) => void;
  /** Opens a row's diff on its side; null on a Host that can't show diffs. */
  readonly onOpenChanges: ((side: StageSide, path: string, pin: boolean) => void) | null;
  /** The diff tab shown in the Workspace, by id ("diff:staged:/abs/path"). */
  readonly shownDiff: string | null;
}

const dirtyUnder = (place: Place, tabs: TabsView) =>
  tabs.tabs.filter((tab) => tab.dirty && isUnder(tab.path, place.root));

const Unsaved = ({ place, tabs }: { readonly place: Place; readonly tabs: TabsView }) => {
  const dirty = dirtyUnder(place, tabs);
  const what = dirty.length === 1 ? `${dirty[0]?.label} isn't` : `${dirty.length} files aren't`;

  return (
    <p
      className="text-caption text-text-subtle flex items-center gap-1"
      data-testid="commit-unsaved"
    >
      <span className="min-w-0 truncate">{what} saved ·</span>
      <button
        type="button"
        className="text-text-default hover:text-text-strong shrink-0 cursor-default"
        onClick={() => {
          for (const tab of dirty) void saveFile(place.hostKey, tab.path);
        }}
      >
        Save first
      </button>
    </p>
  );
};

const RunOutput = ({ run }: { readonly run: CommitRunSnapshot }) => {
  const running = run.value === "running";
  const seconds = useSeconds(running ? run.context.startedAt : null);
  const { output, exitCode } = run.context;

  return (
    <div
      className="flex flex-col gap-1.5"
      data-testid={running ? "commit-running" : "commit-failed"}
    >
      <div className="flex items-center gap-2">
        <p
          className={cn(
            "text-caption flex-1 truncate",
            running ? "text-text-default" : "text-failed-text"
          )}
        >
          {running
            ? "Running hooks"
            : `Commit failed${exitCode === null ? "" : ` (exit ${exitCode})`}`}
          {running ? <span className="text-text-subtle"> · {seconds}s</span> : null}
        </p>
        {running || output === "" ? null : (
          <CopyButton
            text={output}
            variant="button"
            buttonVariant="ghost"
            buttonSize="xs"
            label="Copy"
          />
        )}
      </div>
      {output === "" ? null : (
        <CodeWell
          size="sm"
          className="bg-surface-base max-h-48 overflow-y-auto"
          data-testid="commit-output"
        >
          {output.trimEnd()}
        </CodeWell>
      )}
    </div>
  );
};

const CommitBox = ({
  place,
  view,
  staged,
  run,
  tabs,
}: {
  readonly place: Place;
  readonly view: CommitView;
  readonly staged: number;
  readonly run: CommitRunSnapshot;
  readonly tabs: TabsView;
}) => {
  const go = () => (view.canCommit ? commit(place, place.root) : undefined);

  return (
    <div className="flex flex-col gap-2 px-2 pb-1" data-testid="commit-box">
      <MessageField place={place} view={view} onSubmit={go} />
      <Button variant="primary" disabled={!view.canCommit} onClick={go} data-testid="commit-button">
        {view.committing ? "Committing…" : commitLabel(staged)}
        {view.committing ? null : (
          <span className="text-micro opacity-60">{shortcutLabel(FIELD_CHORDS.submit)}</span>
        )}
      </Button>
      {CommitNote.$match(view.note, {
        Running: () => <RunOutput run={run} />,
        CommitFailed: () => <RunOutput run={run} />,
        WriteFailed: () => <WriteFailed place={place} />,
        Unsaved: () => <Unsaved place={place} tabs={tabs} />,
        None: () => null,
      })}
    </div>
  );
};

const Clean = ({
  branch,
  committed,
}: {
  readonly branch: string | null;
  readonly committed: string | null;
}) => (
  <div className="flex flex-col gap-1 px-4 py-3" data-testid="changes-empty">
    <p className="text-label text-text-default">No changes</p>
    <p className="text-caption text-text-subtle">
      {branch === null ? "The work tree" : branch} matches its last commit.
    </p>
    {committed === null ? null : (
      <p className="text-caption text-text-subtle mt-2 truncate" data-testid="last-commit">
        Committed · <span className="text-text-default">{committed}</span>
      </p>
    )}
  </div>
);

export const GitPanel = (props: GitPanelProps) => {
  const { place, git, lists, tabs, hostLabel, onOpen, onOpenChanges, shownDiff } = props;

  const draft = useCommitDraft(place.key);
  const run = useCommitRun(place.key);
  const [asked, setConfirming] = useState<string | null>(null);
  const [forGood, setForGood] = useState<string | null>(null);

  const view = commitViewOf({
    message: draft.message,
    staged: lists.staged.length,
    unstaged: lists.unstaged.length,
    run: run.value,
    suggestion: draft.suggestion,
    unsaved: dirtyUnder(place, tabs).length > 0,
  });

  const locked = view.committing;

  const rowKeys = new Set([
    ...lists.staged.map((row) => rowKey("staged", row)),
    ...lists.unstaged.map((row) => rowKey("unstaged", row)),
  ]);

  // A Discard closes when a commit locks the rows or its row goes; it never reopens by itself.
  const confirming = asked !== null && !locked && rowKeys.has(asked) ? asked : null;

  if (asked !== null && confirming === null) setConfirming(null);

  if (view.clean) return <Clean branch={git.branch} committed={draft.committed} />;

  const section = (side: StageSide, rows: ReadonlyArray<StageRow>) => (
    <StageSection
      place={place}
      side={side}
      rows={rows}
      active={selectedPath(side, shownDiff, tabs.active)}
      locked={locked}
      confirming={confirming}
      onOpen={onOpen}
      onOpenChanges={onOpenChanges === null ? null : (path, pin) => onOpenChanges(side, path, pin)}
      onMove={(moved) =>
        void (side === "staged" ? unstage : stage)(place, place.root, allPaths(moved))
      }
      onAskDiscard={(row) => setConfirming(row === null ? null : rowKey(side, row))}
      onDiscard={(row) => {
        setConfirming(null);
        void discard(place, place.root, row, tabs).then((outcome) =>
          outcome === "confirm" ? setForGood(row.path) : undefined
        );
      }}
    />
  );

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pt-1 pb-2"
      data-testid="git-panel"
    >
      <CommitBox place={place} view={view} staged={lists.staged.length} run={run} tabs={tabs} />
      {section("staged", lists.staged)}
      {section("unstaged", lists.unstaged)}
      <ConfirmDelete
        path={forGood}
        host={hostLabel}
        onCancel={() => setForGood(null)}
        onConfirm={(path) => {
          setForGood(null);
          void deleteForGood(place, path, tabs);
        }}
      />
    </div>
  );
};
