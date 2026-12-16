/**
 * OpenCode Subagents. Its `subagent` tool starts a child session (`parentID`) that works in
 * the background: the parent's run goes on, the child's events arrive on the same stream
 * under its own session id, and when it goes idle OpenCode puts a synthetic report in the
 * parent's inbox, which starts a run nobody typed. Each child is a Subagent of the Polaris
 * Turn that spawned it, and its items are the Subagent's own.
 */
import { BackgroundTask, type BackgroundTaskRef, SubagentId, type TurnId } from "@polaris/protocol";
import { HarnessEvent } from "../HarnessDriver.ts";

const { BackgroundTasksChanged, SubagentEnded, SubagentStarted } = HarnessEvent;

type Ending = "completed" | "failed" | "interrupted";

export interface SubagentScope {
  readonly turnId: TurnId;
  readonly subagentId: SubagentId;
}

interface Child {
  readonly turnId: TurnId;
  readonly title: string;
  running: boolean;
  /** Its latest reply, which OpenCode sends the parent as its report. */
  report: string | null;
}

export class OpenCodeSubagents {
  private readonly children = new Map<string, Child>();
  /** Children that went idle and whose report the parent hasn't taken up yet. */
  private readonly reports = new Set<string>();

  /** The Subagent a session is, if it is one of ours. */
  scopeOf(sessionId: string): SubagentScope | undefined {
    const child = this.children.get(sessionId);

    return child === undefined
      ? undefined
      : { turnId: child.turnId, subagentId: SubagentId.make(sessionId) };
  }

  /** Every child session's id: their tool calls may use the session's tools. */
  ids(): ReadonlyArray<string> {
    return [...this.children.keys()];
  }

  /** A child session was created in `turnId`, by the tool call `parentItemId` when known. */
  started(
    sessionId: string,
    turnId: TurnId,
    parentItemId: string | null,
    about: { readonly title: string; readonly agent: string | null; readonly model: string | null }
  ): HarnessEvent[] {
    if (this.children.has(sessionId)) return [];
    this.children.set(sessionId, { turnId, title: about.title, running: true, report: null });

    return [
      SubagentStarted({
        turnId,
        subagentId: SubagentId.make(sessionId),
        parentItemId,
        ...about,
        background: true,
      }),
      this.tasks(),
    ];
  }

  replied(sessionId: string, text: string) {
    const child = this.children.get(sessionId);

    if (child !== undefined) child.report = text;
  }

  /** The child's run ended: it is done, and its report is on its way to the parent. */
  /** Whether `sessionId` is one of ours and still running. */
  running(sessionId: string): boolean {
    return this.children.get(sessionId)?.running === true;
  }

  ended(sessionId: string, status: Ending): HarnessEvent[] {
    const child = this.children.get(sessionId);

    if (child === undefined || !child.running) return [];
    child.running = false;
    this.reports.add(sessionId);

    return [
      SubagentEnded({ subagentId: SubagentId.make(sessionId), status, report: child.report }),
      this.tasks(),
    ];
  }

  /** The parent took up `sessionId`'s report: the tasks its next Turn was started by. */
  takeReport(sessionId: string) {
    this.reports.delete(sessionId);
    const tasks: ReadonlyArray<BackgroundTaskRef> = [{ id: sessionId, kind: "subagent" }];

    return { tasks, changed: this.tasks() };
  }

  private tasks(): HarnessEvent {
    const running = [...this.children].filter(([, child]) => child.running);

    return BackgroundTasksChanged({
      tasks: running.map(
        ([id, child]) => new BackgroundTask({ id, kind: "subagent", description: child.title })
      ),
      reportsPending: this.reports.size > 0,
    });
  }
}
