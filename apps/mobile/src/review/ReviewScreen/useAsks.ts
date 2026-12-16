/**
 * Asking the reviewer from the phone (Paper MX-S) over the Desktop App's protocol: each question is
 * a `review.askFinding` on the finding, which continues the reviewer's own read-only session; the
 * answers are read off that session's feed. The questions and feeds live in `asks.ts`.
 */
import type { DaemonClient } from "@polaris/client/rpc";
import {
  type ConnectionState,
  type RiskFindingId,
  type RiskSummary,
  SessionId,
} from "@polaris/protocol";
import { Effect, Fiber, Stream } from "effect";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { awayLabel } from "../../home/model/away.ts";
import type { LiveHost } from "../../runtime/hostConnection.ts";
import { type AskReply, type AskScope, asks, type FollowSession } from "./asks.ts";

export type { AskEntry } from "./asks.ts";

/** The Host's name and Connection State, as the Review gate reads them; null unlinked. */
export interface AskHost {
  readonly name: string;
  readonly state: ConnectionState;
}

/** Why the sheet can't send: null when it can. Away, it names the Host's real state (away.ts). */
export const askBlocked = (
  live: LiveHost | null,
  summary: RiskSummary | null,
  host: AskHost | null
): string | null => {
  if (live === null)
    return (host === null ? null : awayLabel(host.state, host.name)) ?? "The host isn't connected";

  if (!live.capabilities.includes("review.ask")) return "This host can’t answer follow-ups yet";

  if (summary === null || summary.layers.agent.status === "running")
    return "The reviewer is still reading the change";

  if (summary.reviewer?.sessionId == null || summary.layers.agent.status !== "completed")
    return "Rules only: there’s no reviewer to ask";

  return null;
};

/** The reviewer's session over `client`, its last ten Turns. */
const followOver =
  (client: DaemonClient): FollowSession =>
  (sessionId, on) => {
    const fiber = Effect.runFork(
      client
        .subscribeSession({
          sessionId: SessionId.make(sessionId),
          afterSequence: null,
          turnLimit: 10,
        })
        .pipe(
          Stream.runForEach((item) => Effect.sync(() => on.item(item))),
          Effect.ignore,
          // Interrupting it on cleanup ends it too; `follow` has stopped listening by then.
          Effect.ensuring(Effect.sync(on.end))
        )
    );

    return () => void Effect.runPromise(Fiber.interrupt(fiber));
  };

const askOver = (
  client: DaemonClient,
  summaryId: RiskSummary["id"],
  findingId: RiskFindingId,
  question: string
): Promise<AskReply> =>
  Effect.runPromise(
    client["review.askFinding"]({ summaryId, findingId, question }).pipe(
      Effect.match({
        onSuccess: (r): AskReply => ({ ok: true, sessionId: r.sessionId, turnId: r.turnId }),
        onFailure: (error): AskReply => ({ ok: false, message: error.message }),
      })
    )
  );

export const useAsks = (
  hostId: string,
  live: LiveHost | null,
  host: AskHost | null,
  summary: RiskSummary | null
) => {
  // Renders again whenever a question or a followed session moves.
  useSyncExternalStore(asks.subscribe, asks.version);
  const summaryId = summary?.id ?? null;

  const scope = useMemo<AskScope | null>(
    () => (summaryId === null ? null : { hostId, summaryId }),
    [hostId, summaryId]
  );

  // A Teammate's statement refresh replaces `live` but keeps its client: no resubscribe.
  const client = live?.client ?? null;
  const sessions = scope === null ? "" : asks.following(scope).join("\n");

  useEffect(() => {
    if (client === null || scope === null || sessions === "") return;
    const stops = sessions.split("\n").map((id) => asks.follow(scope, id, followOver(client)));

    return () => stops.forEach((stop) => stop());
  }, [client, scope, sessions]);

  const entries = scope === null ? [] : asks.entries(scope, host?.state);

  const ask = useCallback(
    (findingId: RiskFindingId, question: string) => {
      if (client === null || summary === null || scope === null || question.trim() === "") return;
      const text = question.trim();

      asks.ask(scope, findingId, text, () => askOver(client, summary.id, findingId, text));
    },
    [client, summary, scope]
  );

  return { asks: entries, ask, blocked: askBlocked(live, summary, host) };
};
