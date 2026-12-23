/**
 * One Task's Logbook (Paper L1, L3): its header, then entries oldest first by Attempt, earlier
 * Attempts folded to their boundary and verdict. It keeps to the bottom while new entries land.
 */
import { cn, Kbd } from "@polaris/ui";
import { useMemo, useState } from "react";
import type { Facts } from "../../model/facts.ts";
import { type AttemptMark, type LogbookLog, logRowsOf, timelineOf } from "../../model/logbook.ts";
import type { TaskRow } from "../../model/index.ts";
import { ConstellationMark, TaskGlyph } from "../glyphs.tsx";
import { ID_TONE, TONE } from "../rows.tsx";
import { LogRows } from "./LogRows.tsx";

export const TaskHeader = ({
  row,
  constellation,
  current,
}: {
  readonly row: TaskRow;
  readonly constellation: string;
  /** The Task's latest boundary in its Logbook, which numbers Attempts as the Daemon does. */
  readonly current: AttemptMark | null;
}) => {
  const { task, attempt } = row;
  const area = task.area ?? [];

  return (
    <header
      className="border-hairline px-panel flex shrink-0 flex-col gap-1 border-b pt-2.5 pb-3"
      data-testid="logbook-header"
    >
      <div className="text-caption flex h-4 min-w-0 items-center gap-1.5">
        <ConstellationMark size={12} />
        <span className="text-text-subtle shrink-0">{constellation}</span>
        {task.group == null ? null : (
          <span className="text-text-faint min-w-0 truncate">› {task.group}</span>
        )}
        <span className="grow" />
        <Kbd>esc</Kbd>
        <span className="text-text-faint shrink-0">all tasks</span>
      </div>
      <div className="flex h-6 min-w-0 items-center gap-2.5">
        <TaskGlyph glyph={row.look.glyph} harness={row.harness} size={12} />
        <span className={cn("text-caption shrink-0 font-mono", ID_TONE[row.look.idTone])}>
          {task.id}
        </span>
        <h2 className="text-text-strong min-w-0 grow truncate text-[15px] leading-5 font-medium">
          {task.title}
        </h2>
        <span className={cn("text-caption shrink-0", TONE[row.look.wordTone])}>
          {row.look.word}
        </span>
      </div>
      {attempt === null ? null : (
        <p className="text-caption text-text-subtle truncate pl-5">
          attempt {current?.number ?? row.attemptNumber}
          {row.actor === "" ? "" : ` · ${row.actor}`}
        </p>
      )}
      {area.length === 0 && attempt === null ? null : (
        <p className="text-caption text-text-faint gap-gap flex min-w-0 items-center pl-5">
          {area.length === 0 ? null : (
            <>
              <span className="shrink-0">Area</span>
              <span className="text-micro text-text-subtle min-w-0 truncate font-mono">
                {area.join(" ")}
              </span>
            </>
          )}
          {attempt === null ? null : (
            <>
              <span className="shrink-0">{area.length === 0 ? "branch" : "· branch"}</span>
              <span className="text-micro text-text-subtle min-w-0 shrink truncate font-mono">
                {attempt.branch}
              </span>
            </>
          )}
        </p>
      )}
    </header>
  );
};

export const TaskLog = ({
  taskId,
  log,
  facts,
}: {
  readonly taskId: string;
  readonly log: LogbookLog;
  readonly facts: Facts;
}) => {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const rows = useMemo(() => logRowsOf(timelineOf(log, taskId), open), [log, taskId, open]);

  if (rows.length === 0)
    return (
      <div className="text-body text-text-subtle px-panel grid flex-1 place-items-center text-center">
        Nothing in {taskId}'s logbook yet. Its brief and every claim, review and note land here.
      </div>
    );

  return (
    <LogRows
      key={taskId}
      label={`${taskId}'s logbook`}
      rows={rows}
      log={log}
      facts={facts}
      onOpen={(id) => setOpen((ids) => new Set(ids).add(id))}
    />
  );
};
