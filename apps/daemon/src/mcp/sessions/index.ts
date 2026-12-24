import type { SettingsTools } from "../tools/settings.ts";
/**
 * What the session tools read from the owning Daemon: another session's Turns
 * (`read_worker`, the history tools) and a session's background commands (`wait_for_command`).
 */
import type { CommandId, SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import type { EventStore } from "../../store/EventStore.ts";
import type { ServiceError } from "../../services.ts";
import { type Notifier, NotifyOutcome, notifier, type NotifyInput } from "./notify.ts";
import {
  HistoryOutcome,
  history,
  type ListOptions,
  type ReadOptions,
  type SearchOptions,
} from "./history.ts";
import { pairingVisibility } from "../../constellation/sweeps/index.ts";
import { readUserTranscript } from "./read.ts";
import { readWithSessionPrivacy } from "../../sharedMemory/crossSession.ts";
import { WaitOutcome, waitForCommand } from "./wait.ts";
import { SecretOutcome, type SecretRequestInput } from "../../secrets/requests.ts";

export { TRANSCRIPT_LIMIT, transcriptText } from "./transcript.ts";

export { type Finished, WaitOutcome } from "./wait.ts";

export {
  HistoryOutcome,
  SEARCH_TURN_BUDGET,
  type HistoryScope,
  type ListOptions,
  type ReadOptions,
  type SearchOptions,
} from "./history.ts";

export {
  type AutomaticInput,
  type AutomaticOutcome,
  NOTIFY_INTERVAL_MS,
  type Notifier,
  NotifyOutcome,
  notifier,
  type NotifyInput,
} from "./notify.ts";

export interface TranscriptOptions {
  /** How many of the latest Turns. */
  readonly turns: number;
  /** Only Turns from this one-based number on; null for the latest. */
  readonly since: number | null;
}

export interface WaitOptions {
  /** A background task id; null waits for every background command. */
  readonly task: string | null;
  readonly timeoutMs: number;
}

import type { DataSessionTools } from "./data.ts";

import type { TraceSessionTools } from "../tools/traces.ts";

import type { ProfileSessionTools } from "../tools/profile.ts";

import type { RequestSessionTools } from "./requests.ts";

import type { OriginSessionTools } from "./origins.ts";
import type { ExposureSessionTools } from "../../exposure/agent.ts";

import type { VulnerabilitySessionTools } from "./vulnerabilities.ts";

export { type VulnerabilitySessionTools, sessionVulnerabilityTools } from "./vulnerabilities.ts";

export {
  type OriginSessionTools,
  type OriginsQuery,
  OriginsOutcome,
  sessionOriginTools,
} from "./origins.ts";

import type { SessionControlInput } from "./control.ts";
import type { StartRefusal } from "./placement.ts";
import type { CommandRejected, NotFound, NotGranted } from "@polaris/protocol";

export { StartRefusal } from "./placement.ts";

import type { SubagentSessions } from "../../subagents/spawn/index.ts";
import type { ScheduleSessionTools } from "../tools/schedules.ts";

export interface SessionTools {
  readonly subagent?: SubagentSessions;
  readonly control?: (
    caller: SessionId,
    input: SessionControlInput,
    /** The call's command id; a retry passes the same one and acts once. */
    commandId?: CommandId
  ) => Effect.Effect<string, CommandRejected | NotFound | NotGranted | StartRefusal>;

  readonly settings?: SettingsTools;
  readonly profiles?: ProfileSessionTools;
  readonly traces?: TraceSessionTools;
  readonly data?: DataSessionTools;
  readonly requests?: RequestSessionTools;
  /** The `origins` tool, where the Daemon runs `Origins` (ADR 0111). */
  readonly origins?: OriginSessionTools;
  /** The `exposure` tool, where the Daemon runs Exposure (ENG-1091). */
  readonly exposure?: ExposureSessionTools;
  /** The Vulnerability tools, where the Daemon runs `Vulnerabilities` (ADR 0123). */
  readonly vulnerabilities?: VulnerabilitySessionTools;
  /** `schedules` and `schedule`, where the Daemon runs `Schedules` (ADR 0145). */
  readonly schedules?: ScheduleSessionTools;
  /**
   * The session's user Turns as `Text`, numbered as the conversation shows them; `NotFound` when this Daemon doesn't hold the session or the
   * caller may not read it, `Withheld` when `pairingVisibility` hides it (V-408).
   */
  readonly transcript: (
    caller: SessionId,
    sessionId: SessionId,
    options: TranscriptOptions
  ) => Effect.Effect<HistoryOutcome, ServiceError>;
  readonly waitForCommand: (
    sessionId: SessionId,
    options: WaitOptions
  ) => Effect.Effect<WaitOutcome>;
  /** Records `SessionNotified` under `id`, so a retried call sends once. */
  readonly notify: (
    sessionId: SessionId,
    input: NotifyInput,
    id: CommandId
  ) => Effect.Effect<NotifyOutcome, ServiceError>;
  /** History, as seen from the calling session: its own, its Workspace's or the Host's. */
  readonly listSessions: (
    caller: SessionId,
    options: ListOptions
  ) => Effect.Effect<HistoryOutcome, ServiceError>;
  readonly searchHistory: (
    caller: SessionId,
    options: SearchOptions
  ) => Effect.Effect<HistoryOutcome, ServiceError>;
  readonly readHistory: (
    caller: SessionId,
    options: ReadOptions
  ) => Effect.Effect<HistoryOutcome, ServiceError>;
  /** Opens a Secret Request on the session's Turn in flight and waits for it (ADR 0089). */
  readonly requestSecret: (
    sessionId: SessionId,
    input: SecretRequestInput
  ) => Effect.Effect<SecretOutcome, ServiceError>;
}

export const unavailableSessions: SessionTools = {
  transcript: (_caller, sessionId) =>
    Effect.succeed(HistoryOutcome.NotFound({ reference: sessionId })),
  waitForCommand: () => Effect.succeed(WaitOutcome.Unavailable()),
  notify: () => Effect.succeed(NotifyOutcome.NotFound()),
  listSessions: () => Effect.succeed(HistoryOutcome.NoCaller()),
  searchHistory: () => Effect.succeed(HistoryOutcome.NoCaller()),
  readHistory: () => Effect.succeed(HistoryOutcome.NoCaller()),
  requestSecret: () => Effect.succeed(SecretOutcome.NotFound()),
};

/** The Daemon's session tools, over its EventStore; `notifications` is shared with Polaris's own. */
export const sessionTools = (
  store: EventStore["Service"],
  notifications: Notifier = notifier(store),
  requestSecret: SessionTools["requestSecret"] = unavailableSessions.requestSecret
): SessionTools => ({
  ...history(store),
  requestSecret,
  notify: notifications.notify,
  transcript: (caller, sessionId, options) =>
    Effect.flatMap(store.model, (model): Effect.Effect<HistoryOutcome, ServiceError> => {
      // V-408: the same paired-Sweep rule as read_history, before anything is read.
      const visibility = pairingVisibility(model, caller);

      if (visibility.hidesSession(sessionId))
        return Effect.succeed(
          HistoryOutcome.Withheld({
            reference: sessionId,
            review: visibility.sides.map((side) => side.review).join(", "),
          })
        );

      return readWithSessionPrivacy(store, caller, ({ hides, copies }) => {
        if (hides(sessionId))
          return Effect.succeed(HistoryOutcome.NotFound({ reference: sessionId }));

        return Effect.map(readUserTranscript(store, sessionId, options), (transcript) => {
          if (transcript?.hasContent === true) copies(sessionId);

          return transcript === null
            ? HistoryOutcome.NotFound({ reference: sessionId })
            : HistoryOutcome.Text({ text: transcript.text });
        });
      });
    }),
  waitForCommand: (sessionId, options) => waitForCommand(store, sessionId, options),
});
