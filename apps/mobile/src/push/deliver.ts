/**
 * Sends an answer from a notification. The app may have just woken in the background, so the
 * Host's connection is usually still opening: wait for it, briefly, then dispatch.
 */
import { type ApprovalRequest, SessionStreamItem } from "@polaris/protocol";
import { Effect, Match, Stream } from "effect";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { tracedDispatch } from "../selfTraces/index.ts";
import { unlinkBrowser } from "../devices/unlink.ts";
import { type Answer, answerTo, type AskedAnswer, type BrowserUnlink, denial } from "./answer.ts";

/** Within iOS's ~30 s of background time for a notification action. */
export const ANSWER_WAIT_MS = 20_000;

/**
 * `settled`: the Host no longer has the request open. `in-app`: a plain Always can't answer it.
 * Nothing was sent for either.
 */
export type AnswerOutcome = "sent" | "no-host" | "offline" | "failed" | "settled" | "in-app";

type Sendable = Answer | AskedAnswer | BrowserUnlink;

/** What answering needs of a HostConnection. */
export interface AnswerHost {
  readonly hostId: string;
  readonly isLive: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
  readonly retryNow: () => void;
  readonly unlink: (id: BrowserUnlink["deviceId"]) => Promise<void>;
  /** The request as its session has it open now, null once answered or gone; rejects after `timeoutMs`. */
  readonly request: (asked: AskedAnswer, timeoutMs: number) => Promise<ApprovalRequest | null>;
  readonly dispatch: (payload: Answer["dispatch"]) => Promise<void>;
}

export const answerHost = (host: HostConnection): AnswerHost => ({
  hostId: host.hostId,
  isLive: () => host.live() !== null,
  subscribe: host.subscribe,
  retryNow: host.retryNow,
  unlink: (id) => unlinkBrowser(host, id),
  request: ({ sessionId, requestId }, timeoutMs) =>
    host.run((client) =>
      client.subscribeSession({ sessionId, afterSequence: null, turnLimit: 1 }).pipe(
        Stream.filter(SessionStreamItem.guards.Snapshot),
        Stream.runHead,
        Effect.timeout(timeoutMs),
        Effect.flatMap(Effect.fromOption),
        Effect.map(
          ({ pendingApprovals }) =>
            pendingApprovals.find((r) => r.id === requestId && r.sessionId === sessionId) ?? null
        )
      )
    ),
  dispatch: (payload) =>
    host.run((client) =>
      tracedDispatch(payload.command, payload.commandId, Effect.asVoid(client.dispatch(payload)))
    ),
});

/** Resolves true once `host` is live, false after `timeoutMs`. */
export const whenLive = (host: AnswerHost, timeoutMs: number): Promise<boolean> =>
  new Promise((resolve) => {
    if (host.isLive()) return resolve(true);
    host.retryNow();

    const done = (live: boolean) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(live);
    };

    const timer = setTimeout(() => done(false), timeoutMs);

    const unsubscribe = host.subscribe(() => {
      if (host.isLive()) done(true);
    });
  });

/** Reads the request to allow it: a Daemon from before ENG-1628 denies a write allowed without its scope. */
const sendAsked = async (
  host: AnswerHost,
  asked: AskedAnswer,
  timeoutMs: number
): Promise<AnswerOutcome> => {
  if (asked.reply === "deny") {
    await host.dispatch(denial(asked).dispatch);

    return "sent";
  }

  const request = await host.request(asked, timeoutMs);

  if (request === null) return "settled";
  const answer = answerTo(asked, request);

  if (answer === null) return "in-app";
  await host.dispatch(answer.dispatch);

  return "sent";
};

export const sendAnswer = async (
  hosts: ReadonlyArray<AnswerHost>,
  answer: Sendable,
  timeoutMs = ANSWER_WAIT_MS
): Promise<AnswerOutcome> => {
  const host = hosts.find((h) => h.hostId === answer.hostId);

  if (host === undefined) return "no-host";

  const started = Date.now();

  if (!(await whenLive(host, timeoutMs))) return "offline";

  try {
    if ("reply" in answer)
      return await sendAsked(host, answer, Math.max(0, timeoutMs - (Date.now() - started)));

    if ("deviceId" in answer) await host.unlink(answer.deviceId);
    else await host.dispatch(answer.dispatch);

    return "sent";
  } catch {
    return "failed";
  }
};

/**
 * A cold start's answer (RV2): waits for the linked Hosts to load from the Keychain, then
 * sends to the Hosts as they are then. `hosts` is read after `loaded`, never before.
 */
export const deliverAnswer = async (
  loaded: Promise<void>,
  hosts: () => ReadonlyArray<AnswerHost>,
  answer: Sendable,
  timeoutMs = ANSWER_WAIT_MS
): Promise<AnswerOutcome> => {
  const started = Date.now();

  const ready = await Promise.race([
    loaded.then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), timeoutMs)),
  ]);

  if (!ready) return "offline";

  return sendAnswer(hosts(), answer, Math.max(0, timeoutMs - (Date.now() - started)));
};

/** The local notification for an answer that didn't reach its Host; null once sent. */
export const unsentNotice = (outcome: AnswerOutcome, hostName: string | null) =>
  Match.value(outcome).pipe(
    Match.when("sent", () => null),
    Match.when("no-host", () => ({
      title: "Your answer wasn't sent",
      body: "This iPhone isn't linked to that host anymore.",
    })),
    Match.when("settled", () => ({
      title: "Your answer wasn't sent",
      body: "That request has changed or was already answered. Open Polaris to check.",
    })),
    Match.when("in-app", () => ({
      title: "Your answer wasn't sent",
      body: "Always here can't answer this request. Open Polaris to answer it.",
    })),
    Match.orElse(() => ({
      title: "Your answer wasn't sent",
      body: `${hostName ?? "The host"} didn't answer. Open Polaris to answer again.`,
    }))
  );

/** The notice's data, as a push carries its own: tapping it opens the request's session. */
export const requestData = ({ hostId, sessionId, requestId }: AskedAnswer) => ({
  polaris: { kind: "needs-you", hostId, sessionId, requestId },
});

export const unlinkNotice = (outcome: AnswerOutcome, hostName: string | null) => {
  if (outcome === "sent") return null;

  return {
    title: "Couldn't confirm the browser was unlinked",
    body:
      outcome === "no-host"
        ? "This iPhone isn't linked to that host anymore. Check Devices in the Desktop App."
        : `Open Settings → Devices to check ${hostName ?? "the host"} and try again.`,
  };
};
