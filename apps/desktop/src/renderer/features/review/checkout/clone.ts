/**
 * "Clone on…" (Paper R5, not on any host): clones the pull request's repository into
 * `~/code/<name>` on the Host the user picks, with that Host's git credentials, in a terminal
 * whose output shows in its drawer; once git exits cleanly the folder becomes a Workspace, the
 * PR list matches it, and the pull request is checked out there.
 */
import { WorkspaceId } from "@polaris/protocol";
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import type { OpenPull } from "../../../../shared/api.ts";
import { Commands } from "../../../commands.ts";
import { polaris } from "../../bridge.ts";
import { send } from "../../session/dispatch.ts";
import { runInTerminal } from "../../terminal/actions.ts";
import { followExit } from "./exit.ts";
import { remotesOnHost } from "../../pulls/ui/Publisher.tsx";
import { cloneCommand, clonePath, cloneTransport, cloneUrls } from "./model/clone.ts";
import { cloneMachine } from "./model/cloneFlow.ts";
import { loginShellArgv } from "./model/run.ts";
import { rememberHost, repoName } from "./store.ts";

export interface CloneTarget {
  readonly hostKey: string;
  readonly label: string;
  readonly homeDir: string;
}

export interface CloneState {
  readonly hostKey: string;
  readonly host: string;
  readonly path: string;
  readonly status: "cloning" | "registering" | "added" | "failed";
  readonly message: string | null;
}

/** Repository (`owner/name`, lowercased) → its clone in this window. */
const clones = createMachineStore(cloneMachine);

const stateOf = (repo: string): CloneState | null => {
  const snapshot = clones.get(repo);

  if (snapshot.value === "idle") return null;
  const { hostKey, host, path, message } = snapshot.context;
  // Looking for a free folder is the first step of cloning.
  const status = snapshot.value === "locating" ? "cloning" : snapshot.value;

  return { hostKey, host, path, status, message };
};

/** The last state read per repository, so a render reads the same object until it changes. */
const shown = new Map<string, { readonly snapshot: unknown; readonly state: CloneState | null }>();

const cloneStateOf = (repo: string) => {
  const snapshot = clones.get(repo);
  const last = shown.get(repo);

  if (last?.snapshot === snapshot) return last.state;
  const state = stateOf(repo);

  shown.set(repo, { snapshot, state });

  return state;
};

export const useClone = (pull: OpenPull): CloneState | null => {
  const repo = repoName(pull.repo);

  return useSyncExternalStore(clones.subscribe, () => cloneStateOf(repo));
};

/** The drawer a clone's terminal lives in: the Host has no Workspace for it yet. */
const CLONE_DRAWER = WorkspaceId.make("review-clone");

const exists = async (hostKey: string, path: string) =>
  (await polaris().request("files.stat", { hostKey, path })).ok;

/** The first of `~/code/<name>`, `~/code/<name>-2`… that isn't taken. */
const freePath = async (target: CloneTarget, name: string) => {
  for (let n = 1; n <= 9; n++) {
    const path = clonePath(target.homeDir, name, n);

    if (!(await exists(target.hostKey, path))) return path;
  }

  return clonePath(target.homeDir, name, 10);
};

/** Once git exits cleanly the folder becomes a Workspace; the Host may refuse it (08-8). */
const finished = async (
  repo: string,
  target: CloneTarget,
  path: string,
  name: string,
  code: number | null
) => {
  clones.send(repo, { type: "exited", code });

  // Failed, or a Workspace came to hold the repository meanwhile: nothing to add.
  if (clones.get(repo).value !== "registering") return;

  const ok = await send(
    target.hostKey,
    Commands.RegisterWorkspace({ path, name, origin: "cloned" }),
    "Couldn’t add the cloned folder as a workspace"
  );

  clones.send(repo, { type: "registered", ok });
};

export const cloneOn = async (target: CloneTarget, pull: OpenPull, codeHost: string) => {
  const repo = repoName(pull.repo);
  const { owner, name } = pull.repo;

  // A clone already under way for the repository is never started twice.
  if (!clones.send(repo, { type: "start", hostKey: target.hostKey, host: target.label })) return;
  const path = await freePath(target, name);

  // A Workspace came to hold the repository while the folder was looked for.
  if (!clones.send(repo, { type: "located", path })) return;
  const tabKey = `review-clone:${repo}`;
  const transport = cloneTransport(remotesOnHost(target.hostKey), codeHost);
  const urls = cloneUrls(codeHost, owner, name, transport);

  rememberHost(repo, target.hostKey);

  const terminal = await runInTerminal(
    { hostKey: target.hostKey, workspaceId: CLONE_DRAWER },
    {
      key: tabKey,
      title: `clone ${owner}/${name}`,
      cwd: target.homeDir,
      argv: loginShellArgv(cloneCommand(urls, path)),
    }
  );

  if (terminal === null) {
    clones.send(repo, { type: "unopened" });

    return;
  }

  followExit(target.hostKey, terminal, (code) => void finished(repo, target, path, name, code), {
    onLost: () => clones.send(repo, { type: "lost" }),
  });
};

/** A Workspace holds the repository: a clone that is done, or failed, is forgotten. */
export const forgetClone = (pull: OpenPull) => clones.send(repoName(pull.repo), { type: "held" });

/** Test teardown: every repository's clone is forgotten. */
export const clearClones = () => {
  clones.clear();
  shown.clear();
};
