/**
 * The Turn a "Fork a turn" source forks from (10-10, ADR 0145): the one the user picked while it
 * is still listed, else the latest finished. The pick lives outside the page, so the select and
 * the fork read one value, and leaving Fork a turn and coming back keeps it.
 */
import type { SessionId, TurnId } from "@polaris/protocol";
import { createMachineStore } from "@polaris/view-state";
import { Data } from "effect";
import { createMachine, types } from "xstate";

export type TurnSourceView = Data.TaggedEnum<{
  Loading: Record<never, never>;
  Away: { readonly text: string };
  NoTurns: Record<never, never>;
  Ready: { readonly turnId: TurnId; readonly picked: boolean };
}>;

export const TurnSourceView = Data.taggedEnum<TurnSourceView>();

export interface TurnSourceInput {
  readonly loaded: boolean;
  /** The Host's away line; null while connected. */
  readonly away: string | null;
  /** Finished Turns, latest first. */
  readonly done: ReadonlyArray<TurnId>;
  /** The user's pick for this source session. */
  readonly picked: TurnId | null;
}

export const turnSourceOf = (input: TurnSourceInput): TurnSourceView => {
  if (!input.loaded)
    return input.away === null
      ? TurnSourceView.Loading()
      : TurnSourceView.Away({ text: input.away });
  const latest = input.done[0];

  if (latest === undefined) return TurnSourceView.NoTurns();

  return input.picked !== null && input.done.includes(input.picked)
    ? TurnSourceView.Ready({ turnId: input.picked, picked: true })
    : TurnSourceView.Ready({ turnId: latest, picked: false });
};

interface PickContext {
  readonly sessionId: SessionId | null;
  readonly turnId: TurnId | null;
}

const picked = ({
  event,
}: {
  readonly event: { readonly sessionId: SessionId; readonly turnId: TurnId };
}) => ({
  target: "picked" as const,
  context: { sessionId: event.sessionId, turnId: event.turnId },
});

/** One pick per new-session page; picking in another source session replaces it. */
export const pickMachine = createMachine({
  id: "forkPick",
  schemas: {
    context: types<PickContext>(),
    events: { pick: types<{ readonly sessionId: SessionId; readonly turnId: TurnId }>() },
  },
  context: { sessionId: null, turnId: null },
  initial: "latest",
  states: {
    latest: { on: { pick: picked } },
    picked: { on: { pick: picked } },
  },
});

export const forkPicks = createMachineStore(pickMachine);

/** The pick's key: one per new-session page, kept while the page is open. */
export const forkPage = (hostKey: string, workspaceId: string) => `${hostKey}/${workspaceId}`;

/** The user picked a Turn in the select: only a listed one counts. */
export const pickTurn = (
  page: string,
  sessionId: SessionId,
  done: ReadonlyArray<{ readonly turnId: TurnId }>,
  id: string
) => {
  const turn = done.find((t) => t.turnId === id);

  if (turn !== undefined) forkPicks.send(page, { type: "pick", sessionId, turnId: turn.turnId });
};
