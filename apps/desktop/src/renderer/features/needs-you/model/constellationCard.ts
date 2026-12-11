/**
 * Which card a Constellation item shows (07-6, ADR 0145), with exactly what its actions need, so
 * no card offers an action that can't run. The sidebar's cards and the popover's rows read it.
 */
import type {
  ApprovalRequest,
  AttemptId,
  ConstellationQuestion,
  SessionId,
} from "@polaris/protocol";
import { Data, Match, Option } from "effect";
import type { Plain } from "../../../store/plain.ts";
import type { SetupFact } from "../../sessions/source.ts";
import type { ConstellationItem } from "./constellation.ts";

/** A session this Client can reach: the Host that runs it and its id. */
export interface Reach {
  readonly hostKey: string;
  readonly sessionId: SessionId;
}

/** The worker's Attempt, proven present: what Restart fresh and Compact act on. */
export type WorkerAttempt = NonNullable<ConstellationItem["worker"]>["attempt"];

export interface Answerable {
  readonly question: Plain<ConstellationQuestion>;
  readonly attemptId: AttemptId;
}

export type ConstellationCard = Data.TaggedEnum<{
  Approval: Reach & { readonly request: Plain<ApprovalRequest> };
  Secret: Reach & { readonly request: Plain<ApprovalRequest> };
  /** A Constellation question is answered in place; a Harness question opens the session. */
  Question: { readonly text: string; readonly answer: Option.Option<Answerable> };
  NavigatorDecision: Record<never, never>;
  /** Review opens the worker's Review only when its Host is known here. */
  Claim: { readonly review: Option.Option<Reach> };
  Unclaimed: { readonly restart: Option.Option<WorkerAttempt> };
  SetupFailed: { readonly setup: SetupFact };
  Stale: Record<never, never>;
  /** Start needs the worker's Host and Attempt. */
  Stalled: {
    readonly start: Option.Option<{ readonly hostKey: string; readonly attemptId: AttemptId }>;
  };
  WorkerContext: { readonly share: number; readonly attempt: Option.Option<WorkerAttempt> };
  LeadContext: { readonly share: number };
  /** It waits on you, but nothing here can act on it: the card opens the lead. */
  OpenOnly: Record<never, never>;
}>;

export const ConstellationCard = Data.taggedEnum<ConstellationCard>();

const reachOf = (item: ConstellationItem): Option.Option<Reach> => {
  const sessionId = item.entry?.session.id;

  return item.hostKey === null || sessionId === undefined
    ? Option.none()
    : Option.some({ hostKey: item.hostKey, sessionId });
};

/** The session's own request: a Harness question, a secret, or an approval. */
const ownRequest = (item: ConstellationItem): ConstellationCard => {
  const { request } = item;

  if (request === undefined) return ConstellationCard.OpenOnly();

  if (request.kind === "question")
    return ConstellationCard.Question({ text: request.title, answer: Option.none() });

  return Option.match(reachOf(item), {
    onNone: () => ConstellationCard.OpenOnly(),
    onSome: (reach) =>
      request.kind === "secret"
        ? ConstellationCard.Secret({ ...reach, request })
        : ConstellationCard.Approval({ ...reach, request }),
  });
};

const questionCard = (item: ConstellationItem) =>
  ConstellationCard.Question({
    text: item.question?.text ?? item.request?.title ?? "",
    answer:
      item.question === undefined || item.questionAttemptId === undefined
        ? Option.none()
        : Option.some({ question: item.question, attemptId: item.questionAttemptId }),
  });

const attemptOf = (item: ConstellationItem) => Option.fromNullishOr(item.worker?.attempt);

const claimCard = (item: ConstellationItem) =>
  ConstellationCard.Claim({
    review: Option.flatMap(attemptOf(item), (attempt) =>
      item.hostKey === null
        ? Option.none()
        : Option.some({ hostKey: item.hostKey, sessionId: attempt.sessionId })
    ),
  });

const stalledCard = (item: ConstellationItem) =>
  ConstellationCard.Stalled({
    start: Option.flatMap(attemptOf(item), (attempt) =>
      item.hostKey === null
        ? Option.none()
        : Option.some({ hostKey: item.hostKey, attemptId: attempt.id })
    ),
  });

export const cardOf = (item: ConstellationItem): ConstellationCard =>
  Match.value(item.kind).pipe(
    // A worker's Harness question arrives as kind "question"; here only approvals and secrets.
    Match.when("worker-approval", () =>
      item.request?.kind === "question" ? ConstellationCard.OpenOnly() : ownRequest(item)
    ),
    Match.when("lead", () => ownRequest(item)),
    Match.when("navigator", () =>
      item.request === undefined ? ConstellationCard.NavigatorDecision() : ownRequest(item)
    ),
    Match.when("question", () => questionCard(item)),
    Match.when("claim", () => claimCard(item)),
    Match.when("unclaimed", () => ConstellationCard.Unclaimed({ restart: attemptOf(item) })),
    Match.when("setup", () =>
      item.setup === undefined
        ? ConstellationCard.OpenOnly()
        : ConstellationCard.SetupFailed({ setup: item.setup })
    ),
    Match.when("stale", () => ConstellationCard.Stale()),
    Match.when("stalled", () => stalledCard(item)),
    Match.when("worker-context", () =>
      ConstellationCard.WorkerContext({
        share: item.context ?? 0,
        attempt: attemptOf(item),
      })
    ),
    Match.when("lead-context", () => ConstellationCard.LeadContext({ share: item.context ?? 0 })),
    Match.exhaustive
  );
