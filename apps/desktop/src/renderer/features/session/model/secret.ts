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

/** The Secret Requests a Turn's finished `request_secret` calls settled, as their cards show them. */
const toolSecrets = ({ turn, items }: TurnView): ReadonlyArray<SettledSecret> =>
  items.flatMap((item) => {
    const ending = Predicate.isTagged(item, "ToolCall") ? secretEnding(item) : null;

    if (ending === null) return [];

    const request = new ApprovalRequest({
      id: RequestId.make(`${TOOL_PREFIX}${item.id}`),
      sessionId: turn.sessionId,
      turnId: turn.id,
      kind: "secret",
      title: ending.label,
      detail: null,
      options: [],
      questions: [],
      openedAt: item.startedAt ?? turn.startedAt,
    });

    return [{ request, outcome: ending.outcome }];
  });

/**
 * Settled Secret Requests: those this feed saw end, then those only the `request_secret` call's
 * reply still records (a reload, ENG-631), skipping a label the feed already settled in that Turn.
 */
export const secretCards = (
  views: ReadonlyArray<TurnView>,
  seen: ReadonlyArray<SettledSecret>
): ReadonlyArray<SettledSecret> => {
  const known = new Set(seen.map(({ request }) => `${request.turnId}\u0000${request.title}`));

  return [
    ...seen,
    ...views
      .flatMap(toolSecrets)
      .filter(({ request }) => !known.has(`${request.turnId}\u0000${request.title}`)),
  ];
};

/** A Turn's `request_secret` calls, running or finished, in the order they started. */
const secretCalls = (view: TurnView) =>
  entriesInStartOrder(view).flatMap((entry) => {
    const item = entry.kind === "completed" ? entry.item : entry.live.item;
    const label = item !== null && Predicate.isTagged(item, "ToolCall") ? secretLabel(item) : null;

    return label === null ? [] : [{ id: entry.id, label }];
  });

/**
 * The call each Secret Request's card follows, by request id (ENG-1141): the one its `tool:` id
 * names, else its Turn's first call with its label not yet taken. Subagents' requests have none.
 */
export const secretAnchors = (
  views: ReadonlyArray<TurnView>,
  requests: ReadonlyArray<ApprovalRequest>
): ReadonlyMap<string, string> => {
  const calls = new Map(
    views.map((view): [string, ReturnType<typeof secretCalls>] => [view.turn.id, secretCalls(view)])
  );

  const anchors = new Map<string, string>();

  for (const { id } of requests)
    if (id.startsWith(TOOL_PREFIX)) anchors.set(id, id.slice(TOOL_PREFIX.length));

  const taken = new Set(anchors.values());

  for (const request of requests) {
    if (anchors.has(request.id) || request.subagentId != null) continue;

    const call = calls
      .get(request.turnId)
      ?.find(({ id, label }) => label === request.title && !taken.has(id));

    if (call === undefined) continue;
    anchors.set(request.id, call.id);
    taken.add(call.id);
  }

  return anchors;
};
