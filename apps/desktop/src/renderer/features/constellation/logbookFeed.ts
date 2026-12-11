/**
 * A Logbook's live feed (`constellation.logbook.subscribe`) while the Logbook tab shows it: its
 * first page, then a page per change, merged. A new connection epoch reads it again and keeps
 * what it had on show; an end is a state with Read again, never silence (02-1).
 */
import type { ConstellationId, TaskId } from "@polaris/protocol";
import {
  askAgain,
  askFor,
  askStart,
  type AskState,
  askStep,
  feedEnd,
  type FeedState,
  feedValue,
} from "@polaris/view-state";
import { useEffect, useState } from "react";
import type { IpcError } from "../../../shared/api.ts";
import { useApp } from "../../shell/hooks.ts";
import type { AppState } from "../../store/store.ts";
import { polaris } from "../bridge.ts";
import { emptyLog, type LogbookLog, mergePage } from "./model/logbook.ts";
import { type LogbookReach, type LogbookView, logbookViewOf } from "./model/logbookView.ts";

const statusOf = (s: AppState, hostKey: string) => s.hosts.find((h) => h.key === hostKey)?.status;

const reachOf =
  (hostKey: string) =>
  (s: AppState): LogbookReach => {
    const status = statusOf(s, hostKey);

    if (status?.state !== "connected") return "offline";

    return status.capabilities.includes("constellation.logbook") ? "live" : "unsupported";
  };

/** The connection epoch a read belongs to; a new one reads the Logbook again. */
const epochOf = (hostKey: string) => (s: AppState) => {
  const status = statusOf(s, hostKey);

  return status?.state === "connected" ? status.epoch : -1;
};

interface LogbookInput {
  readonly hostKey: string;
  readonly constellationId: ConstellationId;
  readonly taskId: TaskId | null;
  readonly epoch: number;
}

/** Another epoch of the same read keeps its log on show; another Task starts empty. */
const sameSubject = (a: LogbookInput, b: LogbookInput) =>
  a.hostKey === b.hostKey && a.constellationId === b.constellationId && a.taskId === b.taskId;

const OPTIONS = { sameSubject };

type LogbookFeed = FeedState<LogbookLog, IpcError>;

export interface Logbook {
  readonly view: LogbookView;
  /** Opens the feed again after it ended; what it had stays on show meanwhile. */
  readonly readAgain: () => void;
}

export const useLogbook = (
  hostKey: string,
  constellationId: ConstellationId,
  taskId: TaskId | null
): Logbook => {
  const reach = useApp(reachOf(hostKey));
  const epoch = useApp(epochOf(hostKey));
  const input: LogbookInput = { hostKey, constellationId, taskId, epoch };

  const [state, setState] = useState<AskState<LogbookInput, LogbookLog, IpcError>>(() =>
    askStart(input)
  );

  const current = askFor(state, input, OPTIONS);
  const { attempt } = current.ask;

  useEffect(() => {
    if (reach !== "live") return;
    const ask = { input: { hostKey, constellationId, taskId, epoch }, attempt };
    let log = emptyLog;

    // A reply counts only for this ask: once another Task or a Read again asks, it changes nothing.
    const step = (next: (feed: LogbookFeed) => LogbookFeed) =>
      setState((s) => {
        const at = askFor(s, ask.input, OPTIONS);

        return at.ask.attempt === ask.attempt ? askStep(at, ask, next) : s;
      });

    const subscription =
      taskId === null ? { hostKey, constellationId } : { hostKey, constellationId, taskId };

    return polaris().subscribe("constellation.logbook", subscription, {
      items: (pages) => {
        log = pages.reduce(mergePage, log);
        step((f) => feedValue(f, log));
      },
      end: (error) => step((f) => feedEnd(f, error)),
    });
  }, [reach, attempt, hostKey, constellationId, taskId, epoch]);

  return {
    view: logbookViewOf(reach, current.feed),
    readAgain: () => setState((s) => askAgain(askFor(s, input, OPTIONS))),
  };
};
