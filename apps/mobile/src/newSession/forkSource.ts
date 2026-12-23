/**
 * "Fork a turn" on New session (ENG-1668; the Desktop App's `ForkSource` and `turnSourceOf`): which
 * of the workspace's sessions and finished Turns can be forked, what the picker shows, and why Send waits.
 */
import {
  type HarnessKind,
  harnessTriggered,
  type SessionId,
  type Turn,
  type TurnId,
  TurnTrigger,
} from "@polaris/protocol";
import { Data } from "effect";
import type { Loaded } from "../review/followSession.ts";
import { harnessName } from "../home/model/format.ts";

/** The parts of an agent session the picker reads. */
export interface ForkableSession {
  readonly id: SessionId;
  readonly workspaceId: string;
  readonly title: string;
  readonly harness: HarnessKind;
  readonly state: string;
  readonly turnCount: number;
  readonly updatedAt: string;
}

/** A finished Turn as the user counts them; a fork starts after the last Turn folded into it. */
export interface ForkTurn {
  readonly turnId: TurnId;
  readonly number: number;
  readonly prompt: string;
  /** It ended on a checkpoint, so its fork gets a Worktree of its own (ADR 0005). */
  readonly checkpointed: boolean;
}

/** The workspace's sessions with a Turn to fork, newest first. */
export const forkableIn = (
  sessions: ReadonlyArray<ForkableSession>,
  workspaceId: string | null
): ReadonlyArray<ForkableSession> =>
  sessions
    .filter((s) => s.workspaceId === workspaceId && s.state !== "archived" && s.turnCount > 0)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

export const sessionTitle = ({ title }: Pick<ForkableSession, "title">): string =>
  title === "" ? "Untitled session" : title;

/** Not the user's own Turn: it folds into the one before it (the Desktop App's `harnessStarted`). */
const folds = ({ trigger, idleCompaction }: Turn): boolean =>
  harnessTriggered(trigger) ||
  (trigger != null && TurnTrigger.guards.SubagentsReported(trigger)) ||
  idleCompaction === true;

/** The Turns a fork can start from, latest first, numbered as the thread numbers them. */
export const forkTurnsOf = (turns: ReadonlyArray<Turn>): ReadonlyArray<ForkTurn> => {
  const groups: Array<Array<Turn>> = [];

  for (const turn of turns) {
    const open = groups.at(-1);

    if (open !== undefined && folds(turn)) open.push(turn);
    else groups.push([turn]);
  }

  return groups
    .flatMap((group, i): ReadonlyArray<ForkTurn> => {
      const [opening] = group;
      const last = group.findLast((t) => t.status !== "working");

      if (opening === undefined || last === undefined) return [];

      return [
        {
          turnId: last.id,
          number: opening.userTurnNumber ?? (turns[0]?.index ?? 0) + i + 1,
          prompt: opening.prompt.trim(),
          checkpointed: last.checkpointAfter !== null,
        },
      ];
    })
    .toReversed();
};

export type ForkView = Data.TaggedEnum<{
  /** A Harness card is chosen, or this Host can't fork. */
  Off: Record<never, never>;
  /** No session in this workspace has a Turn. */
  NoSessions: Record<never, never>;
  ChooseSession: Record<never, never>;
  Loading: { readonly session: ForkableSession };
  Away: { readonly session: ForkableSession; readonly text: string };
  Failed: { readonly session: ForkableSession; readonly message: string };
  NoTurns: { readonly session: ForkableSession };
  Ready: { readonly session: ForkableSession; readonly turn: ForkTurn };
}>;

export const ForkView = Data.taggedEnum<ForkView>();

export interface ForkInput {
  readonly forking: boolean;
  /** The workspace's forkable sessions (`forkableIn`). */
  readonly sessions: ReadonlyArray<ForkableSession>;
  readonly sessionId: string | null;
  /** The chosen session's finished Turns, latest first. */
  readonly turns: Loaded<ReadonlyArray<ForkTurn>>;
  /** The Host's away line; null while connected. */
  readonly away: string | null;
  /** The Turn picked for that session; null for the latest. */
  readonly picked: string | null;
}

/** The picked Turn while it is still listed, else the latest finished one. */
export const forkViewOf = (input: ForkInput): ForkView => {
  if (!input.forking) return ForkView.Off();

  if (input.sessions.length === 0) return ForkView.NoSessions();
  const session = input.sessions.find((s) => s.id === input.sessionId);

  if (session === undefined) return ForkView.ChooseSession();

  if (input.turns.kind === "loading")
    return input.away === null
      ? ForkView.Loading({ session })
      : ForkView.Away({ session, text: input.away });

  if (input.turns.kind === "failed")
    return ForkView.Failed({ session, message: input.turns.message });
  const done = input.turns.value;
  const turn = done.find((t) => t.turnId === input.picked) ?? done[0];

  return turn === undefined ? ForkView.NoTurns({ session }) : ForkView.Ready({ session, turn });
};

/** The session the view forks from; null while there is none. */
export const forkSessionOf = (view: ForkView): ForkableSession | null =>
  "session" in view ? view.session : null;

/** What the Turn row says in place of a Turn; null once there is one, or before a session. */
export const turnLine = (view: ForkView): string | null =>
  ForkView.$match(view, {
    Off: () => null,
    NoSessions: () => null,
    ChooseSession: () => null,
    Loading: () => "Loading turns…",
    Away: ({ text }) => text,
    Failed: ({ message }) => message,
    NoTurns: () => "No finished turns",
    Ready: () => null,
  });

/** ADR 0005: a fork works on its own Worktree at the Turn's checkpoint, else in its session's directory. */
export const forksToWorktree = (view: ForkView, isGitRepo: boolean): boolean =>
  isGitRepo && (!ForkView.$is("Ready")(view) || view.turn.checkpointed);

/** Why a fork can't be sent yet; null when it can, or for a Harness's own start. */
export const forkBlocker = (view: ForkView, harness: HarnessKind | null): string | null => {
  if (ForkView.$is("Off")(view)) return null;

  if (ForkView.$is("NoSessions")(view)) return "No sessions here have a turn to fork";

  if (ForkView.$is("ChooseSession")(view)) return "Choose a turn to fork";

  if (ForkView.$is("Ready")(view))
    return view.session.harness === harness
      ? null
      : `${harnessName(view.session.harness)} can't start on this host`;

  return turnLine(view);
};
