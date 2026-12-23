/**
 * New session's "Fork a turn" in React (ENG-1668): whether its card is chosen, the session and Turn
 * picked for this workspace, and that session's Turns followed while the card is chosen.
 */
import type { SessionId, TurnId } from "@polaris/protocol";
import { useEffect, useState } from "react";
import { awayLabel } from "../home/model/away.ts";
import type { Loaded } from "../review/followSession.ts";
import type { NewSessionApi } from "./api.ts";
import {
  type ForkableSession,
  forkableIn,
  forkSessionOf,
  type ForkTurn,
  type ForkView,
  forkViewOf,
} from "./forkSource.ts";
import type { SheetHost, Target } from "./model.ts";
import type { HarnessChoice } from "./useSelection.ts";

/** One place's pick: another Host or workspace never shows it, coming back does. */
interface Picked {
  readonly sessionId: SessionId;
  /** Null follows the latest finished Turn. */
  readonly turnId: TurnId | null;
}

interface Followed {
  readonly key: string;
  readonly turns: Loaded<ReadonlyArray<ForkTurn>>;
}

const LOADING = { kind: "loading" } as const;

export interface ForkChoice {
  /** The Host can fork, so the card is offered. */
  readonly offered: boolean;
  readonly view: ForkView;
  readonly sessions: ReadonlyArray<ForkableSession>;
  /** The chosen session's finished Turns, latest first; empty until they load. */
  readonly turns: ReadonlyArray<ForkTurn>;
  readonly choose: () => void;
  /** Back to a Harness's own start; the picked Turn is kept. */
  readonly leave: () => void;
  readonly pickSession: (session: ForkableSession) => void;
  readonly pickTurn: (turnId: TurnId) => void;
}

export const useForkSource = (
  api: NewSessionApi,
  host: SheetHost | null,
  target: Target | null,
  choice: Pick<HarnessChoice, "harness" | "load" | "setHarness">
): ForkChoice => {
  const [chosen, setChosen] = useState(false);
  const [picks, setPicks] = useState<ReadonlyMap<string, Picked>>(new Map());
  const [followed, setFollowed] = useState<Followed | null>(null);

  const place = target === null ? null : JSON.stringify([target.hostId, target.workspaceId]);
  const pick = place === null ? undefined : picks.get(place);
  const offered = host !== null && host.forkable !== null;
  const forking = chosen && offered;
  const sessions = forkableIn(host?.forkable ?? [], target?.workspaceId ?? null);
  const hostId = host?.hostId ?? null;
  const listed = sessions.some((s) => s.id === pick?.sessionId);
  const following = forking && listed ? (pick?.sessionId ?? null) : null;
  const key = JSON.stringify([hostId, following]);
  const turns = followed?.key === key ? followed.turns : LOADING;

  useEffect(() => {
    if (hostId === null || following === null) return undefined;

    return api.followTurns(hostId, following, (loaded) => setFollowed({ key, turns: loaded }));
  }, [api, hostId, following, key]);

  const view = forkViewOf({
    forking,
    sessions,
    sessionId: pick?.sessionId ?? null,
    turns,
    away: host === null ? null : awayLabel(host.state, host.hostName),
    picked: pick?.turnId ?? null,
  });

  // A fork runs on its session's Harness: the chip, its Models and Send all read the chosen one.
  const wanted = forkSessionOf(view)?.harness ?? null;
  const { harness, load, setHarness } = choice;

  const listsIt = load.kind === "loaded" && load.options.some((o) => o.kind === wanted);

  useEffect(() => {
    if (wanted !== null && listsIt && harness !== wanted) setHarness(wanted);
  }, [wanted, listsIt, harness, setHarness]);

  const keep = (next: Picked) => {
    if (place !== null) setPicks((was) => new Map(was).set(place, next));
  };

  return {
    offered,
    view,
    sessions,
    turns: turns.kind === "ready" ? turns.value : [],
    choose: () => setChosen(true),
    leave: () => setChosen(false),
    pickSession: ({ id }) => {
      if (id !== pick?.sessionId) keep({ sessionId: id, turnId: null });
    },
    pickTurn: (turnId) => {
      if (pick !== undefined) keep({ ...pick, turnId });
    },
  };
};
