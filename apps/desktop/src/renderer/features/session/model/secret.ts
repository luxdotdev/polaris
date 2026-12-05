/**
 * A Secret Request (ADR 0089) as the Desktop App shows it: never approved, only answered with a
 * value on `secret.provide` or declined. Pure, so it is tested.
 */
import { ApprovalRequest, RequestId, SECRET_MAX_BYTES } from "@polaris/protocol";
import { Predicate } from "effect";
import type { IpcError } from "../../../../shared/api.ts";
import {
  entriesInStartOrder,
  type SecretOutcome,
  type SettledSecret,
  type TurnView,
} from "../../../store/sessionModel.ts";
import { secretEnding, secretLabel } from "./polarisTools/index.ts";

export const isSecretRequest = (request: Pick<ApprovalRequest, "kind">) =>
  request.kind === "secret";

export type { SecretOutcome } from "../../../store/sessionModel.ts";

export const SECRET_OUTCOME_TEXT: Readonly<Record<SecretOutcome, string>> = {
  provided: "Saved securely and kept private",
  declined: "Declined",
  ended: "Request ended",
};

export const DEFAULT_SECRET_PLACEHOLDER = "Paste the secret";

export const secretPlaceholder = (request: Pick<ApprovalRequest, "placeholder">) =>
  request.placeholder == null || request.placeholder.trim() === ""
    ? DEFAULT_SECRET_PLACEHOLDER
    : request.placeholder;

export const SECRET_FOOTER =
  "Kept out of chat, in a private file this agent's commands can read for 24 hours";

const bytes = (value: string) => new TextEncoder().encode(value).byteLength;

/** What the typed value would send: trimmed, or why it can't be sent (null message: empty). */
export type SecretDraft =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly problem: string | null };

export const secretDraft = (typed: string): SecretDraft => {
  const value = typed.trim();

  if (value === "") return { ok: false, problem: null };

  if (/[\r\n]/.test(value)) return { ok: false, problem: "Use a single line" };

  if (bytes(value) > SECRET_MAX_BYTES) return { ok: false, problem: "The secret is too long" };

  return { ok: true, value };
};

export const SECRET_SAVE_FAILED = "Couldn't save the secret. Try again.";

/** The Host's own words for a refusal it understood; anything else (transport) is generic. */
export const provideFailure = (error: IpcError): string => {
  if (error.code === "NotFound") return "This request has ended, so the secret wasn't saved.";

  return error.code === "SecretRejected" && error.message.trim() !== ""
    ? error.message
    : SECRET_SAVE_FAILED;
};

/** "8m left": the quiet countdown to an unanswered request's timeout; null once due or unset. */
export const secretTimeLeft = (expiresAt: string | null | undefined, now: number) => {
  if (expiresAt == null) return null;
  const ms = Date.parse(expiresAt) - now;

  if (!(ms > 0)) return null;

  return ms < 60_000 ? "under a minute left" : `${Math.ceil(ms / 60_000)}m left`;
};

/** "Claude Code is asking for a secret": every summary of a Secret Request. */
export const askingForSecret = (who: string) => `${who} is asking for a secret`;

/** A session row's or inbox card's line for a Secret Request: the label only, never the reason. */
export const secretLine = (label: string) => `Asking for a secret · ${label}`;

/** A Secret Request known only from its call's reply: `tool:` and the call's id. */
const TOOL_PREFIX = "tool:";

/** A `request_secret` call that asked: still running, or finished with Polaris's reply. */
interface SecretCall {
  readonly id: string;
  readonly label: string;
  readonly running: boolean;
  readonly ending: { readonly label: string; readonly outcome: SecretOutcome } | null;
  readonly startedAt: string | null;
}

const asked = new WeakMap<TurnView, ReadonlyArray<SecretCall>>();

/** A Turn's calls that asked, in the order they started; a refused call never asked. */
const secretCalls = (view: TurnView): ReadonlyArray<SecretCall> => {
  const hit = asked.get(view);

  if (hit !== undefined) return hit;

  const calls = entriesInStartOrder(view).flatMap((entry): Array<SecretCall> => {
    const item = entry.kind === "completed" ? entry.item : entry.live.item;

    if (item === null || !Predicate.isTagged(item, "ToolCall")) return [];
    const label = secretLabel(item);
    const running = entry.kind === "live" || item.status === "running";
    const ending = running ? null : secretEnding(item);

    if (label === null || (!running && ending === null)) return [];

    return [{ id: entry.id, label, running, ending, startedAt: item.startedAt }];
  });

  asked.set(view, calls);

  return calls;
};

const toolCard = ({ turn }: TurnView, call: SecretCall, outcome: SecretOutcome): SettledSecret => ({
  request: new ApprovalRequest({
    id: RequestId.make(`${TOOL_PREFIX}${call.id}`),
    sessionId: turn.sessionId,
    turnId: turn.id,
    kind: "secret",
    title: call.label,
    detail: null,
    options: [],
    questions: [],
    openedAt: call.startedAt ?? turn.startedAt,
  }),
  outcome,
});

const byOpening = <T>(list: ReadonlyArray<T>, request: (t: T) => ApprovalRequest) =>
  list.toSorted((a, b) => request(a).openedAt.localeCompare(request(b).openedAt));

export interface SecretPlaces {
  /** Settled cards: those this feed saw end, then those only a call's reply records (ENG-631). */
  readonly settled: ReadonlyArray<SettledSecret>;
  /** The call each card follows, by request id; a request without one closes its Turn. */
  readonly anchors: ReadonlyMap<string, string>;
}

/**
 * Pairs each Secret Request with the call that asked (ENG-1141); requests name no call. A pending
 * one waits on a running call: the first left, in the order they opened. One the feed saw end
 * takes, latest first, the latest finished call left (else running). A call nobody took and that
 * finished is a request this feed never saw: its reply makes the card. Subagents' requests stay out.
 */
export const secretPlaces = (
  views: ReadonlyArray<TurnView>,
  seen: ReadonlyArray<SettledSecret>,
  pending: ReadonlyArray<ApprovalRequest>
): SecretPlaces => {
  const callsOf = new Map(
    views.map((view): [string, ReadonlyArray<SecretCall>] => [view.turn.id, secretCalls(view)])
  );

  const anchors = new Map<string, string>();
  const taken = new Set<string>();

  const left = (request: ApprovalRequest) =>
    request.subagentId == null
      ? (callsOf.get(request.turnId) ?? []).filter(
          (call) => call.label === request.title && !taken.has(call.id)
        )
      : [];

  const place = (request: ApprovalRequest, call: SecretCall | undefined) => {
    if (call === undefined) return;
    anchors.set(request.id, call.id);
    taken.add(call.id);
  };

  for (const request of byOpening(pending, (r) => r))
    place(
      request,
      left(request).find((c) => c.running)
    );

  for (const { request } of byOpening(seen, (s) => s.request).reverse()) {
    const calls = left(request);

    place(request, calls.findLast((c) => !c.running) ?? calls.findLast((c) => c.running));
  }

  const replies = views.flatMap((view) =>
    secretCalls(view).flatMap((call) =>
      call.ending === null || taken.has(call.id) ? [] : [toolCard(view, call, call.ending.outcome)]
    )
  );

  for (const { request } of replies) anchors.set(request.id, request.id.slice(TOOL_PREFIX.length));

  return { settled: [...seen, ...replies], anchors };
};
