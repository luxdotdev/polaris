/** Approval rules the Session machine applies: Secret and computer use requests' decisions, and withdrawals. */
import {
  type Actor,
  appDecisionRefusal,
  ApprovalDecision,
  ApprovalQuestion,
  ApprovalRequest,
  DomainEvent,
  QuestionOption,
  type RequestId,
} from "@polaris/protocol";
import type { SessionInput } from "./session.inputs.ts";
import { Predicate, Struct } from "effect";
import type { SessionRecord } from "../store/model.ts";
import { workingTurn } from "../store/model.ts";

/** Turns an answer naming the recorded labels into one naming the labels the asker offered. */
export type ExactAnswer = (decision: ApprovalDecision) => ApprovalDecision;

type Answer = Extract<ApprovalDecision, { readonly _tag: "Answer" }>;

type Selection = { readonly label: string; readonly rest: Selection | null };

type SelectionParse = Selection | "ambiguous";

const SEPARATOR = ", ";

const parseAt = (
  text: string,
  start: number,
  labels: Iterable<string>,
  suffixes: ReadonlyMap<number, SelectionParse>
): SelectionParse | undefined => {
  let selection: Selection | undefined;

  for (const label of labels) {
    if (!text.startsWith(label, start)) continue;
    const end = start + label.length;
    // The whole-text match at offset zero is counted separately.
    const rest = end === text.length && start > 0 ? null : suffixes.get(end + SEPARATOR.length);

    if (rest === undefined || (rest !== null && !text.startsWith(SEPARATOR, end))) continue;

    if (selection !== undefined || rest === "ambiguous") return "ambiguous";
    selection = { label, rest };
  }

  return selection;
};

/** Check the whole label first, then look for competing parses from the last separator back. */
const parseSelection = (
  text: string,
  labels: ReadonlySet<string> | ReadonlyMap<string, string>,
  multiSelect: boolean
): SelectionParse | undefined => {
  const whole = labels.has(text) ? { label: text, rest: null } : undefined;

  if (!multiSelect || labels.size === 0 || !text.includes(SEPARATOR)) return whole;
  const starts = [0];

  for (let comma = text.indexOf(SEPARATOR); comma !== -1;) {
    const start = comma + SEPARATOR.length;
    starts.push(start);
    comma = text.indexOf(SEPARATOR, start);
  }

  const suffixes = new Map<number, SelectionParse>();

  for (const start of starts.reverse()) {
    const parsed = parseAt(text, start, labels.keys(), suffixes);

    if (parsed !== undefined) suffixes.set(start, parsed);
  }

  const split = suffixes.get(0);

  if (split === undefined) return whole;

  return whole === undefined ? split : "ambiguous";
};

const answerLines = (text: string, count: number): ReadonlyArray<string> | null => {
  if (count === 1) return [text];
  const lines = text.split("\n");

  return lines.length === count ? lines : null;
};

/** `labels` redacted, each still telling its option apart: two secrets don't both read `[secret]`. */
const shownLabels = (labels: ReadonlyArray<string>, redact: (text: string) => string) => {
  const taken = new Set(labels.filter((label) => redact(label) === label));

  return labels.map((label) => {
    const shown = redact(label);

    if (shown === label) return label;
    let unique = shown;

    for (let n = 2; taken.has(unique); n++) unique = `${shown} (${n})`;
    taken.add(unique);

    return unique;
  });
};

/**
 * A question's texts and labels as recorded, without live secrets (ADR 0089). `exact` restores the
 * offered labels in an answer; it is null when no label changed, and is never recorded.
 */
export const redactQuestions = (
  asked: Pick<ApprovalRequest, "options" | "questions">,
  redact: (text: string) => string
) => {
  const options = shownLabels(asked.options, redact);

  const questions = asked.questions.map(({ header, question, options, multiSelect }) => {
    const labels = shownLabels(
      options.map(({ label }) => label),
      redact
    );

    return new ApprovalQuestion({
      header: redact(header),
      question: redact(question),
      options: options.map(
        ({ description }, i) =>
          new QuestionOption({
            label: labels[i]!,
            description: description === null ? null : redact(description),
          })
      ),
      multiSelect,
    });
  });

  // Per question, the offered label behind each recorded one; without questions, `options` alone.
  const offered =
    questions.length === 0
      ? [new Map(options.map((label, i) => [label, asked.options[i]!]))]
      : questions.map(
          (question, q) =>
            new Map(
              question.options.map(({ label }, i) => [label, asked.questions[q]!.options[i]!.label])
            )
        );

  const labelIn = (text: string, q: number) => offered[q]?.get(text) ?? text;

  const picksIn = (text: string, q: number, chosen: ReadonlyArray<string> | undefined) => {
    if (chosen !== undefined && chosen.length > 0) {
      return text === chosen.join(SEPARATOR)
        ? chosen.map((pick) => labelIn(pick, q)).join(SEPARATOR)
        : text;
    }

    const parsed = parseSelection(text, offered[q]!, questions[q]?.multiSelect === true);

    if (parsed === undefined || parsed === "ambiguous") return text;
    const labels = [];

    for (let pick: Selection | null = parsed; pick !== null; pick = pick.rest) {
      labels.push(labelIn(pick.label, q));
    }

    return labels.join(SEPARATOR);
  };

  const textOf = ({ text, answers }: Answer) =>
    answerLines(text, offered.length)
      ?.map((line, q) => picksIn(line, q, answers?.[q]))
      .join("\n") ?? text;

  const exact: ExactAnswer = (decision) =>
    ApprovalDecision.guards.Answer(decision)
      ? ApprovalDecision.cases.Answer.make({
          text: textOf(decision),
          ...(decision.answers !== undefined && {
            answers: decision.answers.map((picks, q) => picks.map((pick) => labelIn(pick, q))),
          }),
        })
      : decision;

  const changed = offered.some((labels) => [...labels].some(([shown, label]) => shown !== label));

  return { options, questions, exact: changed ? exact : null };
};

const ambiguousAnswer = (
  questions: ReadonlyArray<ApprovalQuestion>,
  decision: Answer,
  claude: boolean
) => {
  const lines = answerLines(decision.text, questions.length);
  const trimsLines = claude && questions.length > 1 && lines !== null;

  return questions.some((question, q) => {
    if (!question.multiSelect || (decision.answers?.[q]?.length ?? 0) > 0) return false;
    const labels = new Set(question.options.map(({ label }) => label));
    const text = lines?.[q] ?? decision.text;

    if (parseSelection(text, labels, true) === "ambiguous") return true;

    // Claude trims text for each question when the line count matches.
    const trimmed = trimsLines ? text.trim() : text;

    return trimmed !== text && parseSelection(trimmed, labels, true) === "ambiguous";
  });
};

/** Why a text Answer can't close `request`, or null when it can. */
const answerRefusal = (request: ApprovalRequest | undefined, decision: Answer, claude: boolean) => {
  if (request?.grant !== undefined) return "a Grant Approval takes an allow or a deny";

  if (request?.profileAttach !== undefined)
    return "an inspector attach takes an allow once or a deny";

  if (request?.dataSource !== undefined || request?.dataWrite !== undefined)
    return "a Data Source Approval takes an allow or a deny";

  if (request?.origin !== undefined) return "an Origin Approval takes an allow or a deny";

  if (request?.kind === "question" && ambiguousAnswer(request.questions, decision, claude))
    return "This answer is ambiguous. Pick the options instead.";

  return request?.kind === "secret" ? "a Secret Request takes a secret or a decline" : null;
};

/** An Allow that outlives its request: on the Host, a Data Source or the Harness's settings. */
const remembers = (decision: ApprovalDecision) =>
  Predicate.isTagged(decision, "Allow") && (decision.remember || decision.dataScope !== undefined);

/** Why a Teammate can't make `decision`: the owner's secrets, and anything past this request. */
const teammateRefusal = (request: ApprovalRequest | undefined, decision: ApprovalDecision) => {
  if (request?.kind === "secret") return "a Secret Request is the owner's to answer";

  if (remembers(decision))
    return "a Teammate allows this request only; the owner can always allow it";

  return Predicate.isTagged(decision, "Answer") && request?.kind !== "question"
    ? "a Teammate answers a permission request with an allow once or a deny"
    : null;
};

/** Why `decision` can't answer the pending request, or null when it can. */
export const decisionRefusal = (
  record: SessionRecord,
  requestId: RequestId,
  decision: ApprovalDecision,
  actor: Actor | null = null
): string | null => {
  const request = record.pending.get(requestId);

  if (request?.grant !== undefined) {
    if (
      actor != null &&
      !Predicate.isTagged(actor, "Client") &&
      !Predicate.isTagged(actor, "LinkedDevice")
    )
      return "only the user grants session authority";

    if (
      Predicate.isTagged(decision, "Allow") &&
      !request.grant.rememberable &&
      (decision.remember || decision.grantScope !== undefined)
    )
      return "this action needs approval each time";
  }

  if (
    Predicate.isTagged(decision, "Allow") &&
    decision.grantScope !== undefined &&
    request?.grant === undefined
  )
    return "only a Grant Approval takes a grant scope";

  // Only Not now answers it; turning computer use on clears it (the Daemon withdraws it).
  if (request?.kind === "computer-use" && !Predicate.isTagged(decision, "Deny"))
    return "a computer use request takes Not now, or clears once computer use is on";

  // Computer use (ADR 0107): never always for headed input, nor from an Extension.
  const app = request === undefined ? null : appDecisionRefusal(request.kind, decision, actor);

  if (app !== null) return app;

  const teammate = Predicate.isTagged(actor, "Teammate")
    ? teammateRefusal(request, decision)
    : null;

  if (teammate !== null) return teammate;
  const secret = request?.kind === "secret";
  const attach = request?.profileAttach !== undefined;

  return ApprovalDecision.match(decision, {
    Allow: (allow) => {
      if (allow.originScope !== undefined && request?.origin === undefined)
        return "only an Origin Approval takes an origin scope";

      if (attach && (allow.remember || allow.dataScope !== undefined))
        return "an inspector attach requires a new approval every time";

      return secret ? "a Secret Request takes a secret or a decline" : null;
    },
    Answer: (answer) => answerRefusal(request, answer, record.session.harness === "claude"),
    Deny: () => null,
    Provided: () => (secret ? null : `request ${requestId} is not a Secret Request`),
  });
};

/** The kinds computer use opens: Polaris answers its own waiting tool call, never the Harness. */
export const isComputerUseApproval = (request: Pick<ApprovalRequest, "kind">) =>
  request.kind === "app" || request.kind === "headed-input" || request.kind === "computer-use";

/** Back to Working once nothing is pending, but only with a Turn to work on. */
export const backToWork = (record: SessionRecord, closing: RequestId) =>
  record.pending.size === 1 && record.pending.has(closing) && workingTurn(record) !== undefined
    ? ({ state: "working" } as const)
    : undefined;

export interface Withdrawal {
  readonly requestId: RequestId;
  /** The Daemon withdraws a Secret Request that timed out. */
  readonly withdrawnBy: "harness" | "daemon";
  readonly reason: string;
}

export const withdrawn = (record: SessionRecord, withdrawal: Withdrawal) =>
  DomainEvent.cases.ApprovalWithdrawn.make({
    sessionId: record.session.id,
    requestId: withdrawal.requestId,
    withdrawnBy: withdrawal.withdrawnBy,
    reason: withdrawal.reason,
  });

/** Requests only the Daemon raises and answers itself: never forwarded to a Harness. */
export const daemonOwned = (
  request: Pick<ApprovalRequest, "dataSource" | "dataWrite" | "origin" | "profileAttach" | "grant">
) =>
  request.grant !== undefined ||
  request.dataSource !== undefined ||
  request.dataWrite !== undefined ||
  request.origin !== undefined ||
  request.profileAttach !== undefined;

/** One card per origin across the Session's pending requests (ADR 0098). */
const originPending = (record: SessionRecord, origin: string) =>
  [...record.pending.values()].some((request) => request.origin?.origin === origin);

/** Only the Daemon may request Data or origin access; the same pending target shares one card. */
export const canRequestDataApproval = (
  record: SessionRecord,
  event: { type: string; request: ApprovalRequest }
) => {
  if (event.type === "grant.approvalRequested") return event.request.grant !== undefined;

  if (event.request.grant !== undefined) return false;
  const target = event.request.dataSource;

  const write = event.request.dataWrite;

  const attach = event.request.profileAttach;

  const origin = event.request.origin;

  if (event.type === "inspector.approvalRequested")
    return (
      attach !== undefined && target === undefined && write === undefined && origin === undefined
    );

  if (attach !== undefined) return false;

  if (event.type === "harness.approvalRequested") return !daemonOwned(event.request);

  if (origin !== undefined)
    return target === undefined && write === undefined && !originPending(record, origin.origin);

  if (write !== undefined)
    return (
      target === undefined &&
      ![...record.pending.values()].some(
        (request) => request.dataWrite?.fingerprint === write.fingerprint
      )
    );

  if (target === undefined) return false;

  const key = (value: typeof target) =>
    JSON.stringify([
      value.sourceId,
      value.engine,
      value.host,
      value.port,
      value.database,
      value.user,
    ]);

  return ![...record.pending.values()].some(
    (request) => request.dataSource !== undefined && key(request.dataSource) === key(target)
  );
};

/** An upgrade leaves the terminal Harness alive, but its Daemon-owned approval waiters are gone. */
export const withdrawDaemonApprovals = (record: SessionRecord) =>
  [...record.pending.values()].flatMap((request) =>
    !daemonOwned(request)
      ? []
      : [
          withdrawn(record, {
            requestId: request.id,
            withdrawnBy: "daemon",
            reason: "The Daemon restarted during this approval.",
          }),
        ]
  );

/** A remembered Allow is part of the same commit as the user's decision. */
export const rememberedGrant = (
  record: SessionRecord,
  requestId: RequestId,
  decision: ApprovalDecision
): ReadonlyArray<DomainEvent> => {
  const grant = record.pending.get(requestId)?.grant;

  if (
    grant === undefined ||
    !grant.rememberable ||
    !Predicate.isTagged(decision, "Allow") ||
    !decision.remember
  )
    return [];

  return [
    DomainEvent.cases.SessionGrantRemembered.make({
      sessionId: record.session.id,
      workspaceId: record.session.workspaceId,
      kind: grant.kind,
      scope: decision.grantScope ?? "session",
    }),
  ];
};

/** Records a pending question again as the user's; every fold replaces a request by its id. */
export const handedToUser = (
  record: SessionRecord,
  requestId: RequestId
): ReadonlyArray<DomainEvent> => {
  const request = record.pending.get(requestId);

  return request?.kind !== "question" || request.forUser === true
    ? []
    : [
        DomainEvent.cases.ApprovalRequested.make({
          request: new ApprovalRequest(Struct.assign(request, { forUser: true as const })),
        }),
      ];
};

export const resolvedApproval = (
  record: SessionRecord,
  event: Extract<SessionInput, { type: "approval.respond" }>
) =>
  DomainEvent.cases.ApprovalResolved.make({
    sessionId: record.session.id,
    requestId: event.requestId,
    decision: event.decision,
    resolvedBy: event.resolvedBy,
  });

/**
 * A Harness's request as recorded, without live secrets. `textExact` says whether that left its
 * text as asked, and is absent for a tool or a command whose text isn't all of what was asked.
 */
export const redactAsked = (
  asked: Pick<ApprovalRequest, "kind" | "title" | "detail" | "commandText" | "options"> & {
    readonly textWhole?: boolean | undefined;
    readonly questions?: ApprovalRequest["questions"] | undefined;
  },
  redact: (text: string) => string
) => {
  const { options, questions, exact } = redactQuestions(
    { options: asked.options, questions: asked.questions ?? [] },
    redact
  );

  const title = redact(asked.title);
  const detail = asked.detail === null ? null : redact(asked.detail);
  const commandText = asked.commandText === undefined ? undefined : redact(asked.commandText);

  const unchanged =
    title === asked.title && detail === asked.detail && commandText === asked.commandText;

  const partial = (asked.kind === "tool" || asked.kind === "command") && asked.textWhole !== true;

  return {
    title,
    detail,
    commandText,
    textExact: unchanged && partial ? undefined : unchanged,
    options,
    questions,
    exact,
  };
};
