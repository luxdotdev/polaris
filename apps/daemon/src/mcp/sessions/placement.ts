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
import type { Checkout } from "./checkout.ts";

/** A start the input can't place: the field at fault, what was wrong, and what it takes. */
export class StartRefusal extends Schema.TaggedError<StartRefusal>()("StartRefusal", {
  field: Schema.String,
  problem: Schema.String,
  expected: Schema.String,
  /** The Workspace whose git worktrees, once recorded, may hold what's missing. */
  detectIn: Schema.NullOr(WorkspaceId),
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

/** The git checkouts holding `cwd` and an ExistingWorktree's path, as probed; null outside git. */
export interface Probed {
  readonly cwd: Checkout | null;
  readonly path: Checkout | null;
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

const same = (a: string, b: string) => canonical(a) === canonical(b);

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

const refuse = (
  field: string,
  problem: string,
  expected: string,
  detectIn: WorkspaceId | null = null
) => Result.fail(new StartRefusal({ field, problem, expected, detectIn }));

const visible = (model: ReadModel) => [...model.workspaces.values()].filter((w) => !w.hidden);

const named = (workspaces: ReadonlyArray<Workspace>) =>
  listed(workspaces.map((w) => `${w.name} (${w.id})`));

/** Exact name first, then case-insensitive; two Workspaces with the name are refused, not guessed. */
const workspaceNamed = (
  model: ReadModel,
  reference: string
): Result.Result<Workspace, StartRefusal> => {
  const byId = model.workspaces.get(WorkspaceId.make(reference));

  if (byId !== undefined) return Result.succeed(byId);
  const all = [...model.workspaces.values()];
  const exact = all.filter((workspace) => workspace.name === reference);

  const matches =
    exact.length > 0
      ? exact
      : all.filter((workspace) => workspace.name.toLowerCase() === reference.toLowerCase());

  const [only] = matches;

  if (only !== undefined && matches.length === 1) return Result.succeed(only);

  return matches.length > 1
    ? refuse(
        "workspaceId",
        `matches ${matches.length} Workspaces with that name`,
        `one of their ids: ${named(matches)}`
      )
    : refuse(
        "workspaceId",
        "matches no Workspace on this Host",
        `a Workspace id or name: ${named(visible(model))}`
      );
};

const worktreesOf = (model: ReadModel, workspace: Workspace | undefined) =>
  [...model.worktrees.values()].filter(
    (worktree) => workspace === undefined || worktree.workspaceId === workspace.id
  );

/** The Workspace whose main checkout is this repository: where a late Worktree would be recorded. */
const repoWorkspace = (model: ReadModel, checkout: Checkout | null | undefined) =>
  checkout == null
    ? undefined
    : [...model.workspaces.values()].find((workspace) => same(workspace.path, checkout.repo));

const knownPaths = (model: ReadModel, workspace: Workspace | undefined) =>
  listed(worktreesOf(model, workspace).map((w) => w.path));

/** The checkout that holds `cwd`, when it's no Worktree or Workspace Polaris knows. */
const unrecorded = (model: ReadModel, checkout: Checkout, around: Workspace | undefined) => {
  const owner = repoWorkspace(model, checkout);
  const workspace = around ?? owner;

  return refuse(
    "cwd",
    owner === undefined
      ? "is in a folder that is its own git checkout, not a Worktree of a Workspace on this Host"
      : `is in a git worktree of Workspace ${owner.name} that Polaris doesn't know`,
    `a directory in one of ${workspace?.name ?? "its Workspace"}'s Worktrees: ${knownPaths(model, workspace)}`,
    owner?.id ?? null
  );
};

/**
 * The Workspace and Worktree a directory is in: the Worktree whose checkout holds it. Without a
 * git answer, the deepest known Worktree, else the Workspace, holding it.
 */
const fromCwd = (
  model: ReadModel,
  cwd: string,
  checkout: Checkout | null | undefined,
  chosen: Workspace | undefined
): Result.Result<{ workspace: Workspace; worktree: Worktree | undefined }, StartRefusal> => {
  const worktrees = worktreesOf(model, undefined);

  const worktree =
    checkout == null
      ? deepest(worktrees, cwd)
      : worktrees.find((known) => same(known.path, checkout.toplevel));

  const workspace =
    (worktree && model.workspaces.get(worktree.workspaceId)) ??
    deepest([...model.workspaces.values()], cwd);

  // A git checkout that isn't the Workspace's own main checkout: a Worktree not yet recorded.
  if (
    checkout != null &&
    worktree === undefined &&
    (workspace === undefined || !same(workspace.path, checkout.toplevel))
  )
    return repoWorkspace(model, checkout) === undefined && workspace === undefined
      ? refuse(
          "cwd",
          "is in no Workspace or Worktree on this Host",
          `a directory inside a registered Workspace or one of its Worktrees: ${listed(visible(model).map((w) => w.path))}`
        )
      : unrecorded(model, checkout, chosen ?? workspace);

  if (workspace === undefined)
    return refuse(
      "cwd",
      "is in no Workspace or Worktree on this Host",
      `a directory inside a registered Workspace or one of its Worktrees: ${listed(visible(model).map((w) => w.path))}`
    );

  if (chosen !== undefined && workspace.id !== chosen.id)
    return refuse(
      "cwd",
      `is in Workspace ${workspace.name}, not ${chosen.name}`,
      `a directory inside ${chosen.path} or its Worktrees, or leave workspaceId out`
    );

  return Result.succeed({ workspace, worktree });
};

/** The known Worktree at exactly `path`; a directory inside one is not that Worktree. */
const existingWorktree = (
  model: ReadModel,
  path: string,
  checkout: Checkout | null | undefined,
  workspace: Workspace | undefined
): Result.Result<Worktree, StartRefusal> => {
  const worktree = worktreesOf(model, workspace).find((known) => same(known.path, path));

  if (worktree !== undefined) return Result.succeed(worktree);
  const owner = workspace ?? repoWorkspace(model, checkout);

  return refuse(
    "placement.path",
    `isn't the top directory of a Worktree${owner === undefined ? "" : ` of Workspace ${owner.name}`} on this Host`,
    `the top directory of one of its Worktrees: ${knownPaths(model, owner)}, or placement { _tag: "NewWorktree", branch, baseRef } for a new one`,
    checkout != null && same(checkout.toplevel, path)
      ? (repoWorkspace(model, checkout)?.id ?? null)
      : null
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
  input: StartRequest,
  probed: Probed = { cwd: null, path: null }
): Result.Result<PlacedStart, StartRefusal> => {
  const byName =
    input.workspaceId === undefined ? undefined : workspaceNamed(model, input.workspaceId);

  if (byName !== undefined && Result.isFailure(byName)) return Result.fail(byName.failure);
  const chosen = byName?.success;

  const located =
    input.cwd === undefined ? undefined : fromCwd(model, input.cwd, probed.cwd, chosen);

  if (located !== undefined && Result.isFailure(located)) return Result.fail(located.failure);
  const placement = input.placement;

  if (placement === undefined && located !== undefined)
    return inWorktree(located.success.workspace, located.success.worktree);

  const workspace = chosen ?? located?.success.workspace;

  if (placement !== undefined && Predicate.isTagged(placement, "ExistingWorktree")) {
    const worktree = existingWorktree(model, placement.path, probed.path, workspace);

    if (Result.isFailure(worktree)) return Result.fail(worktree.failure);
    const owner = model.workspaces.get(worktree.success.workspaceId);

    if (owner === undefined)
      return refuse("placement.path", "is a Worktree with no Workspace", "a Worktree path");

    return inWorktree(owner, worktree.success);
  }

  const target = workspace ?? model.workspaces.get(own.workspaceId);

  if (target === undefined)
    return refuse(
      "workspaceId",
      "is unset and your Workspace is gone from this Host",
      "a Workspace id or name"
    );

  return placed(target, placement ?? SessionPlacement.cases.InPlace.make({}));
};
