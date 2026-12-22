/**
 * The conversation with what sits over it: the ⌘F find bar and, from three
 * Turns on, the Turn rail. Both bring a row into view through `reveal`.
 */
import type { SessionId } from "@polaris/protocol";
import { Predicate } from "effect";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { useApp, useCommands } from "../../../shell/hooks.ts";
import type { TurnView } from "../../../store/sessionModel.ts";
import { showFailure } from "../dispatch.ts";
import { groupRows, olderRow, type Row, turnStartRow } from "../model/conversation.ts";
import { useOlderTurns } from "../older.ts";
import {
  type CommentTick,
  CommentTicks,
  SelectionComment,
  useSessionComments,
} from "../../comments/index.ts";
import { revisedIds, visualizationTurns } from "../model/polarisTools/index.ts";
import { RAIL_MIN_TURNS } from "../model/rail.ts";
import type { Hit } from "../model/search.ts";
import { groupOf, groupTurns } from "../model/turnGroups.ts";
import { lineHiding } from "../model/turnWork.ts";
import { type TurnRevealFailure, useRequestedTurn } from "../revealTurn.ts";
import { setTurnOpen } from "../state.ts";
import { useWorkHold } from "./useWorkHold.ts";
import { Conversation, type Reveal } from "./Conversation.tsx";
import { createJumpControl, type JumpControl } from "./follow.ts";
import type { RowContext } from "./rows.tsx";
import { TranscriptSearch } from "./TranscriptSearch.tsx";
import { createRowRange, TurnRail } from "./TurnRail.tsx";
import { type VisualizationScope, VisualizationScopeContext } from "./visualization/index.tsx";

/** ⌘F while this conversation is on screen (null while the find bar is closed); ⌘↓ jumps to the end. */
const useFind = (host: RefObject<HTMLDivElement | null>, jump: JumpControl) => {
  const commands = useCommands();
  const [finding, setFinding] = useState<number | null>(null);

  useEffect(() => {
    return commands.register({
      "transcript.find": {
        run: () => setFinding((n) => (n ?? 0) + 1),
        enabled: () => host.current?.checkVisibility() ?? false,
      },
      "transcript.jumpToEnd": {
        run: jump.run,
        enabled: () => jump.available() && (host.current?.checkVisibility() ?? false),
      },
    });
  }, [commands, host, jump]);

  return { finding, close: () => setFinding(null) };
};

/** What each Visualization reads from the whole conversation: which were revised, and where it is. */
const useVisualizationScope = (props: TranscriptProps): VisualizationScope => {
  const { turns, hostKey, sessionId } = props;

  const title = useApp(
    (s) => s.hostModels[hostKey]?.sessions.get(sessionId)?.session.title ?? null
  );

  return useMemo(() => {
    const numbers = visualizationTurns(groupTurns(turns));

    return {
      revised: revisedIds(turns),
      where: (id) => {
        const number = numbers.get(id);

        return number === undefined
          ? title
          : [title, `turn ${number}`].filter((p) => p !== null).join(" · ");
      },
    };
  }, [turns, title]);
};

const turnRevealFailed = (failure: TurnRevealFailure) => {
  const message =
    failure === "load-failed"
      ? "Couldn’t read older turns on this host."
      : "The source turn isn’t in the available session history.";

  showFailure("Couldn’t open the source turn", message);
};

/** A tick per message with Comments, by its row (rows hold finished replies by item id). */
const useCommentTicks = (props: TranscriptProps, rows: ReadonlyArray<Row>) => {
  const { comments } = useSessionComments(props.hostKey, props.sessionId);

  return useMemo((): ReadonlyArray<CommentTick> => {
    const counts = new Map<string, number>();

    for (const c of comments)
      if (Predicate.isTagged(c.anchor, "MessageText"))
        counts.set(c.anchor.messageId, (counts.get(c.anchor.messageId) ?? 0) + 1);

    if (counts.size === 0) return [];

    return rows.flatMap((row, index) => {
      const id = row.kind === "item" && row.entry.kind === "item" ? row.entry.item.id : null;
      const n = id === null ? undefined : counts.get(id);

      return n === undefined
        ? []
        : [{ key: row.key, index, label: `${n} ${n === 1 ? "comment" : "comments"}` }];
    });
  }, [comments, rows]);
};

/** The line a match's row collapses behind, when its Turn's work does. */
const lineOf = (turns: ReadonlyArray<TurnView>, hit: Hit) => {
  const group = groupOf(groupTurns(turns), hit.turnId);

  return group === undefined
    ? null
    : lineHiding(group, groupRows(group, true, false, null), hit.rowKey);
};

export interface TranscriptProps {
  readonly uiKey: string;
  readonly hostKey: string;
  readonly sessionId: SessionId;
  /** The Host can page older Turns (`session.turn-paging`). */
  readonly canPage: boolean;
  readonly turns: ReadonlyArray<TurnView>;
  readonly rows: ReadonlyArray<Row>;
  /** The rows' context; the Transcript adds paging and opening finished work. */
  readonly ctx: Omit<RowContext, "onLoadOlder" | "onSetWorkOpen">;
}

export const Transcript = (props: TranscriptProps) => {
  const { uiKey, turns } = props;
  const host = useRef<HTMLDivElement>(null);
  const [jump] = useState(createJumpControl);
  const find = useFind(host, jump);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [range] = useState(createRowRange);
  const rail = turns.length >= RAIL_MIN_TURNS;
  const older = useOlderTurns({ ...props, enabled: props.canPage });
  const rows = older.state === null ? props.rows : [olderRow(older.state), ...props.rows];
  const setPinned = useWorkHold(uiKey, turns, host);

  // Opened, the work unfolds below its line, which stays where it was clicked.
  const setWorkOpen = (key: string, open: boolean) => {
    if (open) jump.release();
    else jump.settle();
    setTurnOpen(uiKey, key, open);
  };

  const ctx: RowContext = {
    ...props.ctx,
    onLoadOlder: older.load,
    onSetWorkOpen: setWorkOpen,
  };

  const visualizations = useVisualizationScope(props);

  // Reaching the top loads the Turns before the first one shown.
  useEffect(() => {
    return range.subscribe((start) => {
      if (start === 0 && older.state === "idle") older.load();
    });
  }, [range, older]);

  const revealRow = (key: string, align: "center" | "start") =>
    setReveal((r) => ({ key, nonce: (r?.nonce ?? 0) + 1, align }));

  useRequestedTurn(props, rows, older, (key) => revealRow(key, "start"), turnRevealFailed);
  const ticks = useCommentTicks(props, rows);

  return (
    <VisualizationScopeContext value={visualizations}>
      <div ref={host} className="relative flex min-h-0 flex-1 flex-col">
        <Conversation
          key={uiKey}
          jump={jump}
          onPinned={setPinned}
          scrollKey={uiKey}
          rows={rows}
          ctx={ctx}
          reveal={reveal}
          onRange={range.emit}
          gutter={rail}
          firstTurnId={turns[0]?.turn.id ?? null}
        />
        {rail ? (
          <TurnRail
            turns={turns}
            rows={rows}
            range={range}
            onJump={(turnId) => {
              const row = rows[turnStartRow(rows, turnId)];

              if (row !== undefined) revealRow(row.key, "start");
            }}
          />
        ) : null}
        <CommentTicks
          ticks={ticks}
          total={rows.length}
          onJump={(key) => revealRow(key, "center")}
        />
        <SelectionComment
          host={host}
          hostKey={props.hostKey}
          sessionId={props.sessionId}
          turns={turns}
        />
        {find.finding === null ? null : (
          <TranscriptSearch
            turns={turns}
            host={host.current}
            focusNonce={find.finding}
            onReveal={(hit) => {
              setTurnOpen(uiKey, hit.turnId, true);
              const line = lineOf(turns, hit);

              if (line !== null) setTurnOpen(uiKey, line, true);
              revealRow(hit.rowKey, "center");
            }}
            onClose={find.close}
          />
        )}
      </div>
    </VisualizationScopeContext>
  );
};
