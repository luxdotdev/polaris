/**
 * A Secret Request (ADR 0089) as the Desktop App shows it: never approved, only answered with a
 * value on `secret.provide` or declined. Pure, so it is tested.
 */
import { ApprovalRequest, RequestId, SECRET_MAX_BYTES } from "@polaris/protocol";
import { Predicate } from "effect";
import type { IpcError } from "../../../../shared/api.ts";
import type { SecretOutcome, SettledSecret, TurnView } from "../../../store/sessionModel.ts";
import { secretEnding } from "./polarisTools/index.ts";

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

/** A finished `request_secret` call and how Polaris's reply says it ended. */
interface FinishedCall {
  readonly id: string;
  readonly label: string;
  readonly outcome: SecretOutcome;
  readonly startedAt: string | null;
}

const finished = new WeakMap<TurnView, ReadonlyArray<FinishedCall>>();

/** A Turn's finished calls that asked, in order; cached per Turn view. */
const finishedCalls = (view: TurnView): ReadonlyArray<FinishedCall> => {
  const hit = finished.get(view);

  if (hit !== undefined) return hit;

  const calls = view.items.flatMap((item): Array<FinishedCall> => {
    const ending = Predicate.isTagged(item, "ToolCall") ? secretEnding(item) : null;

    return ending === null
      ? []
      : [{ id: item.id, label: ending.label, outcome: ending.outcome, startedAt: item.startedAt }];
  });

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
    openedAt: call.startedAt ?? turn.startedAt,
  }),
  outcome: call.outcome,
});

export interface SecretPlaces {
  /** Settled cards: those this feed saw end, then those only a call's reply records (ENG-631). */
  readonly settled: ReadonlyArray<SettledSecret>;
  /** Where each card goes, by request id: its call's item, or its Subagent's card. */
  readonly anchors: ReadonlyMap<string, string>;
}

const labelKey = (turnId: string, label: string) => `${turnId}\u0000${label}`;

/**
 * Each Secret Request's place, from the call its Daemon names (ENG-1141): after that call, or a
 * Subagent's after its card. One naming none (a Daemon before ENG-1141) closes its Turn. A call's
 * reply makes the card of a request this feed never saw, unless a request names that call (or,
 * naming none, shares its label in that Turn).
 */
export const secretPlaces = (
  views: ReadonlyArray<TurnView>,
  seen: ReadonlyArray<SettledSecret>,
  pending: ReadonlyArray<ApprovalRequest>
): SecretPlaces => {
  const known = [...seen.map(({ request }) => request), ...pending];
  const named = new Set<string>();
  const unnamed = new Set<string>();
  const anchors = new Map<string, string>();

  for (const request of known) {
    const { callId, subagentId } = request;

    if (callId == null) {
      unnamed.add(labelKey(request.turnId, request.title));
      continue;
    }

    named.add(callId);
    anchors.set(request.id, subagentId ?? callId);
  }

  const replies = views.flatMap((view) =>
    finishedCalls(view).flatMap((call) =>
      named.has(call.id) || unnamed.has(labelKey(view.turn.id, call.label))
        ? []
        : [toolCard(view, call)]
    )
  );

  for (const { request } of replies) anchors.set(request.id, request.callId ?? "");

  return { settled: [...seen, ...replies], anchors };
};
