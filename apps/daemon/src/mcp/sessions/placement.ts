/**
 * Where a `sessions start` runs: its Workspace and placement, from `workspaceId` (an id or a
 * name), `cwd` and `placement`, resolved against the Worktrees this Daemon knows (ENG-1161).
 */
import {
  type AgentSession,
  SessionPlacement,
  type Workspace,
  WorkspaceId,
  type Worktree,
} from "@polaris/protocol";
import { Predicate, Result, Schema } from "effect";
import { realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ReadModel } from "../../store/model.ts";

/** A start the input can't place: the field at fault, what was wrong, and what it takes. */
export class StartRefusal extends Schema.TaggedError<StartRefusal>()("StartRefusal", {
  field: Schema.String,
  problem: Schema.String,
  expected: Schema.String,
  /** A git worktree made after its Workspace was registered may be what's missing. */
  undetected: Schema.Boolean,
}) {}

export interface PlacedStart {
  readonly workspaceId: WorkspaceId;
  readonly placement: SessionPlacement;
  /** Where the session will run, in words: its directory and, for a Worktree, its branch. */
  readonly where: string;
}

export interface StartRequest {
  readonly workspaceId?: string;
  readonly cwd?: string;
  readonly placement?: SessionPlacement;
}

const LISTED = 6;

/** The real path when it exists (macOS /tmp is /private/tmp); otherwise the absolute path. */
export const canonical = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
};

const contains = (dir: string, path: string) => {
  const rel = relative(canonical(dir), canonical(path));

  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

const deepest = <T extends { readonly path: string }>(items: ReadonlyArray<T>, path: string) =>
  items
    .filter((item) => contains(item.path, path))
    .sort((a, b) => b.path.length - a.path.length)[0];

const listed = (items: ReadonlyArray<string>) =>
  items.length > LISTED
    ? `${items.slice(0, LISTED).join(", ")} and ${items.length - LISTED} more`
    : items.join(", ");

const refuse = (field: string, problem: string, expected: string, undetected = false) =>
  Result.fail(new StartRefusal({ field, problem, expected, undetected }));

const workspaceNamed = (
  model: ReadModel,
  reference: string
): Result.Result<Workspace, StartRefusal> => {
  const all = [...model.workspaces.values()];

  const found =
    model.workspaces.get(WorkspaceId.make(reference)) ??
    all.find((workspace) => workspace.name === reference) ??
    all.find((workspace) => workspace.name.toLowerCase() === reference.toLowerCase());

  return found === undefined
    ? refuse(
        "workspaceId",
        `no Workspace "${reference}" on this Host`,
        `a Workspace id or name: ${listed(all.flatMap((w) => (w.hidden ? [] : [`${w.name} (${w.id})`])))}`
      )
    : Result.succeed(found);
};

const worktreesOf = (model: ReadModel, workspace: Workspace | undefined) =>
  [...model.worktrees.values()].filter(
    (worktree) => workspace === undefined || worktree.workspaceId === workspace.id
  );

/** The Workspace and Worktree a directory is in: the deepest known Worktree, else the Workspace. */
const fromCwd = (
  model: ReadModel,
  cwd: string,
  chosen: Workspace | undefined
): Result.Result<{ workspace: Workspace; worktree: Worktree | undefined }, StartRefusal> => {
  const worktree = deepest(worktreesOf(model, chosen), cwd);

  const workspace =
    (worktree && model.workspaces.get(worktree.workspaceId)) ??
    deepest([...model.workspaces.values()], cwd);

  if (workspace === undefined)
    return refuse(
      "cwd",
      `${cwd} is in no Workspace or Worktree on this Host`,
      `a directory inside a registered Workspace or one of its Worktrees: ${listed(
        [...model.workspaces.values()].flatMap((w) => (w.hidden ? [] : [w.path]))
      )}`,
      true
    );

  if (chosen !== undefined && workspace.id !== chosen.id)
    return refuse(
      "cwd",
      `${cwd} is in Workspace ${workspace.name}, not ${chosen.name}`,
      `a directory inside ${chosen.path} or its Worktrees, or leave workspaceId out`
    );

  return Result.succeed({ workspace, worktree });
};

const existingWorktree = (
  model: ReadModel,
  path: string,
  workspace: Workspace | undefined
): Result.Result<Worktree, StartRefusal> => {
  const worktree = deepest(worktreesOf(model, workspace), path);

  if (worktree !== undefined) return Result.succeed(worktree);
  const known = worktreesOf(model, workspace).map((w) => w.path);

  return refuse(
    "placement.path",
    `${path} isn't a Worktree${workspace === undefined ? "" : ` of Workspace ${workspace.name}`} on this Host`,
    known.length === 0
      ? `the path of a git worktree of the Workspace (git worktree list), or placement { _tag: "NewWorktree", branch, baseRef } for a new one`
      : `a Worktree path: ${listed(known)}`,
    true
  );
};

const placed = (workspace: Workspace, placement: SessionPlacement, worktree?: Worktree) => {
  const where = SessionPlacement.match(placement, {
    InPlace: () => workspace.path,
    NewWorktree: ({ branch }) =>
      `a new Worktree at ${join(workspace.worktreeRoot, branch.trim())} on branch ${branch.trim()}`,
    ExistingWorktree: ({ path }) =>
      worktree?.branch ? `${path} on branch ${worktree.branch}` : path,
    ReviewCheckout: ({ checkoutId }) => `Review Checkout ${checkoutId}`,
  });

  return Result.succeed({ workspaceId: workspace.id, placement, where } satisfies PlacedStart);
};

const inWorktree = (workspace: Workspace, worktree: Worktree | undefined) =>
  worktree === undefined || worktree.isMain
    ? placed(workspace, SessionPlacement.cases.InPlace.make({}))
    : placed(
        workspace,
        SessionPlacement.cases.ExistingWorktree.make({ path: worktree.path }),
        worktree
      );

/** Resolves a start's Workspace and placement; the caller's own Workspace when nothing names one. */
export const placeStart = (
  model: ReadModel,
  own: Pick<AgentSession, "workspaceId">,
  input: StartRequest
): Result.Result<PlacedStart, StartRefusal> => {
  const named =
    input.workspaceId === undefined ? undefined : workspaceNamed(model, input.workspaceId);

  if (named !== undefined && Result.isFailure(named)) return Result.fail(named.failure);
  const chosen = named?.success;
  const located = input.cwd === undefined ? undefined : fromCwd(model, input.cwd, chosen);

  if (located !== undefined && Result.isFailure(located)) return Result.fail(located.failure);
  const placement = input.placement;

  if (placement === undefined && located !== undefined)
    return inWorktree(located.success.workspace, located.success.worktree);

  const workspace = chosen ?? located?.success.workspace;

  if (placement !== undefined && Predicate.isTagged(placement, "ExistingWorktree")) {
    const worktree = existingWorktree(model, placement.path, workspace);

    if (Result.isFailure(worktree)) return Result.fail(worktree.failure);
    const owner = model.workspaces.get(worktree.success.workspaceId);

    if (owner === undefined)
      return refuse("placement.path", `${placement.path} has no Workspace`, "a Worktree path");

    return inWorktree(owner, worktree.success);
  }

  const target = workspace ?? model.workspaces.get(own.workspaceId);

  if (target === undefined)
    return refuse("workspaceId", "your Workspace is gone from this Host", "a Workspace id or name");

  return placed(target, placement ?? SessionPlacement.cases.InPlace.make({}));
};
