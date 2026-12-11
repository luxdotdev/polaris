/**
 * A Secret Request (ADR 0089) as the Desktop App shows it: never approved, only answered with a
 * value on `secret.provide` or declined. Pure, so it is tested.
 */
import { approvalKey } from "../../../../shared/approvalKey.ts";
import {
  ApprovalRequest,
  RequestId,
  SECRET_MAX_BYTES,
  type SubagentId,
  type TurnItem,
} from "@polaris/protocol";
import { Predicate } from "effect";
import type { IpcError } from "../../../../shared/api.ts";
import type { SecretOutcome, SettledSecret, TurnView } from "../../../store/sessionModel.ts";
import { secretEnding } from "./polarisTools/index.ts";

export const isSecretRequest = (request: Pick<ApprovalRequest, "kind">) =>
  request.kind === "secret";

export type { SecretOutcome } from "../../../store/sessionModel.ts";

export const SECRET_OUTCOME_TEXT: Readonly<Record<SecretOutcome, string>> = {
  provided: "Saved privately",
  declined: "Declined",
  ended: "Request ended",
};

export const DEFAULT_SECRET_PLACEHOLDER = "Paste the secret";

export const secretPlaceholder = (request: Pick<ApprovalRequest, "placeholder">) =>
  request.placeholder == null || request.placeholder.trim() === ""
    ? DEFAULT_SECRET_PLACEHOLDER
    : request.placeholder;

export const SECRET_FOOTER =
  "Kept out of the conversation. Saved to a private file readable by this agent for 24 hours.";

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

/** A finished `request_secret` call, whose Subagent made it, and how Polaris's reply says it ended. */
interface FinishedCall {
  readonly id: string;
  readonly subagentId: SubagentId | null;
  readonly label: string;
  readonly outcome: SecretOutcome;
  readonly startedAt: string | null;
}

const finishedIn = (items: ReadonlyArray<TurnItem>, subagentId: SubagentId | null) =>
  items.flatMap((item): Array<FinishedCall> => {
    const ending = Predicate.isTagged(item, "ToolCall") ? secretEnding(item) : null;

    return ending === null
      ? []
      : [{ id: item.id, subagentId, ...ending, startedAt: item.startedAt }];
  });

const finished = new WeakMap<TurnView, ReadonlyArray<FinishedCall>>();

/** A Turn's finished calls that asked, its own then its Subagents'; cached per Turn view. */
const finishedCalls = (view: TurnView): ReadonlyArray<FinishedCall> => {
  const hit = finished.get(view);

  if (hit !== undefined) return hit;

  const calls = [
    ...finishedIn(view.items, null),
    ...view.subagents.flatMap(({ subagent, items }) => finishedIn(items, subagent.id)),
  ];

  finished.set(view, calls);

  return calls;
};

const toolCard = ({ turn }: TurnView, call: FinishedCall): SettledSecret => ({
  request: new ApprovalRequest({
    id: RequestId.make(`${TOOL_PREFIX}${call.id}`),
    sessionId: turn.sessionId,
    turnId: turn.id,
    kind: "secret",
    title: call.label,
    detail: null,
    options: [],
    questions: [],
    callId: call.id,
    subagentId: call.subagentId,
    openedAt: call.startedAt ?? turn.startedAt,
  }),
  outcome: call.outcome,
});

export interface SecretPlaces {
  /** Settled cards: those this feed saw end, then those only a call's reply records (ENG-631). */
  readonly settled: ReadonlyArray<SettledSecret>;
  /** Where each card goes, by owner and request id: its call's item, or its Subagent's card. */
  readonly anchors: ReadonlyMap<string, string>;
}

/**
 * Each Secret Request's place, from the call its Daemon names (ENG-1141): after that call, or a
 * Subagent's after its card. A request naming none (an older Daemon) pairs with its Turn's call
 * of that label, else closes its Turn; a finished call left unpaired makes the card of a request
 * this feed never saw.
 */
export const secretPlaces = (
  views: ReadonlyArray<TurnView>,
  seen: ReadonlyArray<SettledSecret>,
  pending: ReadonlyArray<ApprovalRequest>
): SecretPlaces => {
  const known = uniqueByApproval([...seen.map(({ request }) => request), ...pending]);
  const named = new Set(known.flatMap(({ callId }) => (callId == null ? [] : [callId])));
  const unnamed = known.filter(({ callId }) => callId == null);
  const paired = new Map<string, string>();

  const replies = views.flatMap((view) =>
    finishedCalls(view).flatMap((call) => {
      if (named.has(call.id)) return [];
      const request = unnamed.find((r) => !paired.has(approvalKey(r)) && asked(view, call, r));

      if (request === undefined) return [toolCard(view, call)];
      paired.set(approvalKey(request), call.id);

      return [];
    })
  );

  const anchors = new Map<string, string>();

  for (const request of [...known, ...replies.map((r) => r.request)]) {
    const key = approvalKey(request);
    const call = request.callId ?? paired.get(key);

    if (call != null) anchors.set(key, request.subagentId ?? call);
  }

  return { settled: [...uniqueSettled(seen), ...replies], anchors };
};

/** A request from a Daemon that names no call (before ENG-1141) asked by this call: same Turn,
 * Subagent and label. Each request pairs with one call, in order, so equal labels stay apart. */
const asked = ({ turn }: TurnView, call: FinishedCall, request: ApprovalRequest) =>
  request.sessionId === turn.sessionId &&
  request.turnId === turn.id &&
  (request.subagentId ?? null) === call.subagentId &&
  request.title === call.label;

const sameApproval = (a: ApprovalRequest, b: ApprovalRequest) =>
  a.sessionId === b.sessionId && a.id === b.id;

const uniqueByApproval = (requests: ReadonlyArray<ApprovalRequest>) =>
  requests.filter((r, n) => requests.findIndex((other) => sameApproval(other, r)) === n);

const uniqueSettled = (seen: ReadonlyArray<SettledSecret>) =>
  seen.filter((s, n) => seen.findIndex((other) => sameApproval(other.request, s.request)) === n);
