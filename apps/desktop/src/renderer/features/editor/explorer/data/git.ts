/**
 * The Changes tab's writes (capability `git.write`): stage, unstage, discard
 * and commit. Each write re-reads `git.status`; a refusal toasts the Host's reason.
 */
import type { GitCommitItem } from "@polaris/protocol";
import { PixelFailedIcon, showToast } from "@polaris/ui";
import { Match } from "effect";
import { createElement } from "react";
import { polaris } from "../../../bridge.ts";
import type { StageRow } from "../model/stage.ts";
import type { TabsView } from "../../index.ts";
import { type DeleteOutcome, deleteEntry, type Place } from "./actions.ts";
import { forgetCommitRuns, sendRun, useCommitRun } from "./commitRun.ts";
import { draftOf, patch } from "./draft.ts";
import { refreshGit } from "./fetch.ts";

export { type CommitDraft, setMessage, useCommitDraft } from "./draft.ts";

export { forgetCommitRuns, useCommitRun };

const failed = (title: string, message: string) =>
  showToast({
    source: "starlight",
    icon: createElement(PixelFailedIcon, { size: 16 }),
    title,
    message,
  });

type PathsMethod = "git.stage" | "git.unstage" | "git.discard";

const write = async (
  place: Place,
  cwd: string,
  method: PathsMethod,
  paths: ReadonlyArray<string>
) => {
  if (paths.length === 0) return;
  const result = await polaris().request(method, { hostKey: place.hostKey, cwd, paths });

  if (!result.ok) failed("Couldn't change the index", result.error.message);
  await refreshGit(place.key, place.hostKey, place.root);
};

export const stage = (place: Place, cwd: string, paths: ReadonlyArray<string>) =>
  write(place, cwd, "git.stage", paths);

export const unstage = (place: Place, cwd: string, paths: ReadonlyArray<string>) =>
  write(place, cwd, "git.unstage", paths);

/** Tracked: back to the index's version. Untracked: to the Host's trash, as Delete does. */
export const discard = async (
  place: Place,
  cwd: string,
  row: StageRow,
  tabs: TabsView
): Promise<DeleteOutcome> => {
  if (!row.untracked) {
    await write(place, cwd, "git.discard", row.paths);

    return "done";
  }

  const outcome = await deleteEntry(place, row.path, false, tabs);
  await refreshGit(place.key, place.hostKey, place.root);

  return outcome;
};

/** Where the Host has no trash, after ConfirmDelete. */
export const deleteForGood = async (place: Place, path: string, tabs: TabsView) => {
  await deleteEntry(place, path, true, tabs);
  await refreshGit(place.key, place.hostKey, place.root);
};

const onItem = (place: Place, attempt: number, message: string, item: GitCommitItem) => {
  Match.value(item).pipe(
    Match.tagsExhaustive({
      Output: ({ text }) => void sendRun(place.key, { type: "output", attempt, text }),
      Committed: () => {
        if (!sendRun(place.key, { type: "committed", attempt })) return;
        patch(place.key, () => ({ message: "", committed: message.split("\n")[0] ?? "" }));
        void refreshGit(place.key, place.hostKey, place.root);
      },
      Failed: ({ exitCode }) => {
        if (!sendRun(place.key, { type: "failed", attempt, exitCode })) return;
        void refreshGit(place.key, place.hostKey, place.root);
      },
    })
  );
};

/** Numbers each commit, so a settled feed's late events never reach the next run. */
let attempts = 0;

/** Streams the hooks' output into the run; the message stays until the commit lands. */
export const commit = (place: Place, cwd: string) => {
  const { message } = draftOf(place.key);
  const attempt = ++attempts;

  if (!sendRun(place.key, { type: "start", attempt, at: Date.now() })) return;

  polaris().subscribe(
    "git.commit",
    { hostKey: place.hostKey, cwd, message },
    {
      items: (items) => {
        for (const item of items) onItem(place, attempt, message, item);
      },
      // An end with no Committed or Failed before it fails the run (a no-op once it settled).
      end: (error) => {
        if (sendRun(place.key, { type: "ended", attempt, error: error?.message ?? null }))
          void refreshGit(place.key, place.hostKey, place.root);
      },
    }
  );
};
