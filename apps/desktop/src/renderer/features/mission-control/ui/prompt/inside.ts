/**
 * What Tab shows inside a session (its Turns and the files its agent changed) and inside a
 * Workspace (its sessions and Worktrees), as rows of the same list (ENG-1370). Pure.
 */
import { TurnId, type TurnItem } from "@polaris/protocol";
import { Predicate } from "effect";
import type { HostModel, SessionEntry } from "../../../../store/hostModel.ts";
import type { SessionModel, TurnView } from "../../../../store/sessionModel.ts";
import { isUnder, relative, resolve } from "../../../editor/explorer/model/paths.ts";
import { railTurns } from "../../../session/model/rail.ts";
import { groupTurns } from "../../../session/model/turnGroups.ts";
import { itemScore } from "../../model/ranking.ts";
import { isNeedsYou, stableMerge } from "../../model/sections.ts";
import type {
  ChangedFileItem,
  LeadItem,
  MissionItem,
  SessionItem,
  TurnRowItem,
  WorktreeItem,
} from "../../model/types.ts";
import { isTaskSession } from "../items.ts";
import { ranked } from "./prefix.ts";
import type { SessionTarget, WorkspaceTarget } from "./state.ts";

/** Most rows a group lists; its heading counts the rest, and typing finds them. */
export const INSIDE_CAP = 50;

export interface InsideGroup {
  readonly id: "sessions" | "worktrees" | "turns" | "files";
  readonly items: ReadonlyArray<MissionItem>;
  /** Rows past the cap. */
  readonly overflow: number;
}

/** With a query, the group with the best match comes first, as a query's kinds do (ADR 0141). */
const bestFirst = (
  groups: ReadonlyArray<InsideGroup>,
  text: string
): ReadonlyArray<InsideGroup> => {
  const best = ({ items: [first] }: InsideGroup) =>
    first === undefined ? 0 : (itemScore(text, first) ?? 0);

  return text === "" ? groups : groups.toSorted((a, b) => best(b) - best(a));
};

const groupsOf = (
  lists: ReadonlyArray<readonly [InsideGroup["id"], ReadonlyArray<MissionItem>]>,
  text: string
): ReadonlyArray<InsideGroup> =>
  bestFirst(
    lists.flatMap(([id, all]) => {
      const items = ranked(all, text);

      return items.length === 0
        ? []
        : [
            {
              id,
              items: items.slice(0, INSIDE_CAP),
              overflow: Math.max(0, items.length - INSIDE_CAP),
            },
          ];
    }),
    text
  );

type SessionRow = SessionItem | LeadItem;

const isSessionRow = (item: MissionItem): item is SessionRow =>
  item.kind === "session" || item.kind === "lead";

/** Needs You first, then the latest to change. */
const sessionRows = (
  items: ReadonlyArray<MissionItem>,
  model: HostModel,
  target: WorkspaceTarget
): ReadonlyArray<SessionRow> => {
  const updated = (item: SessionRow) =>
    Date.parse(model.sessions.get(item.sessionId)?.session.updatedAt ?? "") || 0;

  return items
    .filter(isSessionRow)
    .filter(
      (item) =>
        item.hostKey === target.hostKey &&
        model.sessions.get(item.sessionId)?.session.workspaceId === target.workspaceId
    )
    .toSorted((a, b) => Number(isNeedsYou(b)) - Number(isNeedsYou(a)) || updated(b) - updated(a));
};

/** Each Worktree by its branch; a Constellation worker's is reached through its Lead (ENG-586). */
const worktreeRows = (model: HostModel, target: WorkspaceTarget): ReadonlyArray<WorktreeItem> => {
  const inWorktree = new Map<string, SessionEntry>();

  for (const entry of model.sessions.values()) {
    const { worktreeId, state } = entry.session;

    if (worktreeId !== null && state !== "archived") inWorktree.set(worktreeId, entry);
  }

  return [...model.worktrees.values()].flatMap((worktree): Array<WorktreeItem> => {
    if (worktree.isMain || worktree.workspaceId !== target.workspaceId) return [];
    const creator = worktree.createdBySessionId;
    const created = creator === null ? undefined : model.sessions.get(creator);

    if (created !== undefined && isTaskSession(created)) return [];
    const active = created?.session.state === "archived" ? undefined : created;
    const entry = inWorktree.get(worktree.id) ?? active;

    if (entry !== undefined && isTaskSession(entry)) return [];

    return [
      {
        kind: "worktree",
        id: `worktree\u0000${target.hostKey}\u0000${worktree.id}`,
        title: worktree.branch ?? worktree.head.slice(0, 7),
        aliases: [entry?.session.title ?? "", "worktree"].filter((a) => a !== ""),
        hostKey: target.hostKey,
        workspaceId: target.workspaceId,
        sessionId: entry?.session.id ?? null,
        path: worktree.path,
      },
    ];
  });
};

export const insideWorkspace = (
  items: ReadonlyArray<MissionItem>,
  model: HostModel,
  target: WorkspaceTarget,
  text: string
): ReadonlyArray<InsideGroup> =>
  groupsOf(
    [
      ["sessions", sessionRows(items, model, target)],
      ["worktrees", worktreeRows(model, target)],
    ],
    text
  );

const changedBy = (items: ReadonlyArray<TurnItem>): ReadonlyArray<string> =>
  items.flatMap((item) =>
    Predicate.isTagged(item, "FileChange") && item.status === "completed"
      ? item.changes.map((change) => change.path)
      : []
  );

const changed = new WeakMap<TurnView, ReadonlyArray<string>>();

/** The paths a Turn and its Subagents changed; kept per Turn, so a streaming one redoes its own. */
const turnPaths = (view: TurnView): ReadonlyArray<string> => {
  const hit = changed.get(view);

  if (hit !== undefined) return hit;
  const paths = [...changedBy(view.items), ...view.subagents.flatMap((s) => changedBy(s.items))];

  changed.set(view, paths);

  return paths;
};

const turnRows = (
  target: SessionTarget,
  turns: ReadonlyArray<TurnView>
): ReadonlyArray<TurnRowItem> =>
  railTurns(turns)
    .map((turn): TurnRowItem => ({
      kind: "turn",
      id: `turn\u0000${target.hostKey}\u0000${target.sessionId}\u0000${turn.turnId}`,
      title: turn.opening.trim().split("\n", 1)[0] || `Turn ${turn.number}`,
      aliases: [`turn ${turn.number}`],
      hostKey: target.hostKey,
      sessionId: target.sessionId,
      turnId: TurnId.make(turn.turnId),
      number: turn.number,
      prompt: turn.opening,
      files: turn.files,
    }))
    .toReversed();

/** Files under the session's folder, the latest changed first, each at the last Turn that did. */
const fileRows = (target: SessionTarget, session: SessionModel): ReadonlyArray<ChangedFileItem> => {
  const cwd = session.session?.cwd;

  if (cwd === undefined) return [];
  const rows = new Map<string, ChangedFileItem>();

  for (const group of groupTurns(session.turns).toReversed()) {
    for (const raw of group.views.flatMap(turnPaths).toReversed()) {
      const full = resolve(cwd, raw);

      if (!isUnder(full, cwd)) continue;
      const path = relative(full, cwd);

      if (rows.has(path)) continue;
      rows.set(path, {
        kind: "changed-file",
        id: `changed\u0000${target.hostKey}\u0000${target.sessionId}\u0000${path}`,
        title: path.slice(path.lastIndexOf("/") + 1),
        aliases: [path],
        hostKey: target.hostKey,
        sessionId: target.sessionId,
        turnId: group.id,
        number: group.number,
        path,
      });
    }
  }

  return [...rows.values()];
};

export const insideSession = (
  target: SessionTarget,
  session: SessionModel,
  text: string
): ReadonlyArray<InsideGroup> =>
  groupsOf(
    [
      ["turns", turnRows(target, session.turns)],
      ["files", fileRows(target, session)],
    ],
    text
  );

/** Late rows never move the focused one, nor any still present, nor a group already shown. */
export const mergeInside = (
  shown: ReadonlyArray<InsideGroup>,
  next: ReadonlyArray<InsideGroup>,
  focusedId: string | null
): ReadonlyArray<InsideGroup> => {
  const placeOf = (group: InsideGroup) => {
    const at = shown.findIndex((g) => g.id === group.id);

    return at === -1 ? shown.length : at;
  };

  return next
    .toSorted((a, b) => placeOf(a) - placeOf(b))
    .map((group) => {
      const before = shown.find((g) => g.id === group.id);

      if (before === undefined) return group;
      const items = stableMerge(before.items, group.items, focusedId);

      return { ...group, items: items.slice(0, Math.max(INSIDE_CAP, group.items.length)) };
    });
};

/** Whether the rows are all there: a session's Turns come over its feed, once its Host is reached. */
export type InsideFeed = "ready" | "reading" | "away";

export const insideFeed = (synchronized: boolean, connected: boolean): InsideFeed => {
  if (synchronized) return "ready";

  return connected ? "reading" : "away";
};
