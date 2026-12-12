/**
 * An Agent Session's Review reads its Schema Diff: the Turn picked (or the whole session),
 * refetched as Turns end, the Turns' numbers for its provenance, and "Open in Data" on the
 * session's own Data tabs.
 */
import { SCHEMA_DIFF_CAPABILITY, type SessionId } from "@polaris/protocol";
import { useCallback, useMemo } from "react";
import type { HostView } from "../../../../shared/api.ts";
import { useShellActions } from "../../../shell/hooks.ts";
import type { TurnView } from "../../../store/sessionModel.ts";
import { openTable } from "../../data/index.ts";
import { hasCapability } from "../../session/hooks.ts";
import type { ReviewTurn, TurnPick } from "../data/source.ts";
import { prunedNote } from "./copy.ts";
import { shownSources } from "./model.ts";
import type { ReviewSchema } from "./section.ts";
import { useSchemaDiffState } from "./useSchemaDiff.ts";

export interface ReviewSchemaInput {
  readonly hostKey: string;
  readonly sessionId: SessionId;
  readonly host: HostView | undefined;
  readonly turns: ReadonlyArray<ReviewTurn>;
  readonly pick: TurnPick;
  readonly views: ReadonlyArray<TurnView>;
}

/** What the comparison spans, as the body's caption says it. */
export const schemaScope = (turns: ReadonlyArray<ReviewTurn>, pick: TurnPick) => {
  if (pick.kind === "all") return "Across this session";
  const turn = turns.find((t) => t.id === pick.turnId);

  return turn === undefined ? "Start → end of the turn" : `Start → end of turn ${turn.number}`;
};

/** The picked Turn's group, its opening Turn first: the diff spans them all (ENG-672). */
const pickedGroup = (turns: ReadonlyArray<ReviewTurn>, pick: TurnPick) =>
  pick.kind === "turn"
    ? turns.find((t) => t.id === pick.turnId)?.turns.map((t) => t.id)
    : undefined;

export const useReviewSchema = ({
  hostKey,
  sessionId,
  host,
  turns,
  pick,
  views,
}: ReviewSchemaInput): ReviewSchema | null => {
  const actions = useShellActions();
  const supported = hasCapability(host, SCHEMA_DIFF_CAPABILITY);
  const ended = views.filter((v) => v.turn.status !== "working").length;

  const state = useSchemaDiffState({
    hostKey,
    sessionId,
    turn: pick.kind === "turn" ? pick.turnId : undefined,
    turns: pickedGroup(turns, pick),
    supported,
    ended,
  });

  const onOpenTable = useCallback<ReviewSchema["onOpenTable"]>(
    (source, table) => {
      openTable(source.source.name, table, { hostKey, sessionId });
      actions.selectSession({ hostKey, sessionId });
      actions.setMode("data");
    },
    [actions, hostKey, sessionId]
  );

  // While the new pick is read (or failed), the files list keeps the last answer's rows.
  const diff = state === null ? null : state.kind === "ready" ? state.value : state.last;

  const status = useMemo<ReviewSchema["status"]>(
    () =>
      state === null || state.kind === "ready"
        ? { kind: "ready" }
        : state.kind === "reading"
          ? { kind: "reading" }
          : { kind: "failed", message: state.message },
    [state]
  );

  const sources = useMemo(() => shownSources(diff), [diff]);
  const scope = schemaScope(turns, pick);
  const turn = pick.kind === "turn" ? pick.turnId : undefined;

  const turnNumber = useMemo(() => {
    const numbers = new Map<string, number>(
      turns.flatMap((t) => t.turns.map((x) => [x.id, t.number] as const))
    );

    return (id: string) => numbers.get(id);
  }, [turns]);

  return useMemo(
    () =>
      state === null
        ? null
        : { sources, status, scope, turn, turnNumber, pruned: prunedNote(diff), onOpenTable },
    [state, diff, status, sources, scope, turn, turnNumber, onOpenTable]
  );
};
