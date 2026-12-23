/**
 * Moving a Workspace on its Host, and a Host on this Mac (docs/adr/0152). A Workspace's order is
 * the Host's, so a move shows at once here and is dropped if the Host refuses it.
 */
import { type Command, moveWorkspace, orderWorkspaces, type WorkspaceId } from "@polaris/protocol";
import { useMemo } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { HostView } from "../../shared/api.ts";
import { Commands } from "../commands.ts";
import { hasCapability } from "../features/session/hooks.ts";
import { mayDispatchKind } from "../features/session/deviceGrants.ts";
import { send } from "../features/session/dispatch.ts";
import { placeBefore, withMoved } from "../routes/barMoves.ts";
import type { Navigation, WorkspaceTarget } from "../routes/navigation.ts";
import { barHosts } from "../routes/topBar.ts";
import type { HostModel } from "../store/hostModel.ts";
import type { AppState } from "../store/store.ts";
import { useConnection, useNavigation } from "./hooks.ts";

type Models = Readonly<Record<string, HostModel>>;

interface PendingMove extends WorkspaceTarget {
  readonly before: WorkspaceId | null;
}

/** Moves sent and not yet folded into their Host's model. */
const pending = createStore<ReadonlyArray<PendingMove>>(() => []);

/** Drops the moves in flight; tests let go of theirs with it. */
export const forgetMoves = () => pending.setState([], true);

/** The Host's event follows its answer; applying a move it already made changes nothing. */
const SETTLE_MS = 1000;

const withMove = (models: Models, { hostKey, workspaceId, before }: PendingMove) => {
  const model = models[hostKey];
  const moved = model?.workspaces.get(workspaceId);

  if (model === undefined || moved === undefined) return models;

  if (before !== null && !model.workspaces.has(before)) return models;
  const workspaces = new Map(model.workspaces);

  for (const w of moveWorkspace(model.workspaces.values(), moved, before)) workspaces.set(w.id, w);

  return { ...models, [hostKey]: { ...model, workspaces } };
};

/** `models` as they read once the moves in flight land. */
export const useMovedModels = (models: Models): Models => {
  const moves = useStore(pending);

  return useMemo(() => moves.reduce(withMove, models), [models, moves]);
};

/** Only a connected Host with `workspace.order` keeps an order, and only this Client's own. */
export const mayMoveOn = (host: HostView): boolean =>
  host.status.state === "connected" &&
  hasCapability(host, "workspace.order") &&
  mayDispatchKind("MoveWorkspace");

export interface MovesInput {
  readonly app: () => AppState;
  readonly navigation: Navigation;
  readonly send: (hostKey: string, command: Command, title: string) => Promise<boolean>;
}

export interface Moves {
  /** Puts it at `to` among `visible`, the Workspaces of its Host on screen. */
  readonly workspace: (
    target: WorkspaceTarget,
    visible: ReadonlyArray<string>,
    to: number
  ) => Promise<boolean>;
  /** Puts the Host at `to` among `visible`, the Hosts on screen. */
  readonly host: (hostKey: string, visible: ReadonlyArray<string>, to: number) => void;
}

export const createMoves = ({ app, navigation, send: dispatch }: MovesInput): Moves => ({
  workspace: async ({ hostKey, workspaceId }, visible, to) => {
    const model = pending.getState().reduce(withMove, app().hostModels)[hostKey];

    if (model === undefined) return false;
    const order = orderWorkspaces(model.workspaces.values()).map((w) => w.id);
    const shown = order.filter((id) => visible.includes(id));
    const before = placeBefore({ order, visible: shown, moved: workspaceId, to });

    if (before === undefined) return false;
    const move = { hostKey, workspaceId, before };

    const settle = () =>
      pending.setState(
        pending.getState().filter((m) => m !== move),
        true
      );

    pending.setState([...pending.getState(), move], true);

    const ok = await dispatch(
      hostKey,
      Commands.MoveWorkspace({ workspaceId, before }),
      "Couldn't move the workspace"
    );

    if (ok) setTimeout(settle, SETTLE_MS);
    else settle();

    return ok;
  },
  host: (hostKey, visible, to) => {
    const order = barHosts({
      hosts: app().hosts,
      models: {},
      order: navigation.store.getState().hostOrder,
    }).map((h) => h.host.key);

    const before = placeBefore({ order, visible, moved: hostKey, to });

    if (before !== undefined) navigation.actions.orderHosts(withMoved(order, hostKey, before));
  },
});

export const useMoves = (): Moves => {
  const { store } = useConnection();
  const navigation = useNavigation();

  return useMemo(() => createMoves({ app: store.getState, navigation, send }), [store, navigation]);
};
