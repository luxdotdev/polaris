import type { SessionId, TurnId } from "@polaris/protocol";
import { Effect } from "effect";
import type { ProtectTransfer } from "../../store/EventStore.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import {
  userQuestionKey,
  type NavigatorSignal,
  type WatchSteerPrefix,
} from "../../store/navigatorWatch.ts";
import { leadDismissalLines, type ListedDismissal } from "../loop/format.ts";
import { frameText } from "./framing.ts";
import { watchPending, watchPrompt, watchQuestion, watchSignalText } from "./watch.ts";
import { watchMessageExcerpt } from "./watchContent.ts";
import type { recoveryPrefix } from "./watchSteer.ts";
import type { WorkerText } from "../statusPrivacy.ts";
import { leadNamesOf, type StatusView } from "../statusView.ts";
import { renderLocalText } from "./renderText.ts";

/** JSON-encoded UTF-8, leaving headroom for the Turn envelope, receipts and Harness framing. */
export const WATCH_PROMPT_BYTES = 128 * 1024;

const encodedBytes = (value: string) => Buffer.byteLength(JSON.stringify(value)) - 2;

class PageBudget {
  private left: number;

  constructor(readonly capacity: number) {
    this.left = capacity;
  }

  /** The longest prefix that fits; an item larger than a whole page still gets one to itself. */
  take<T>(items: ReadonlyArray<T>, cost: (item: T) => number): T[] {
    const page: T[] = [];

    for (const item of items) {
      const bytes = Math.min(cost(item), this.capacity);

      if (bytes > this.left) break;
      page.push(item);
      this.left -= bytes;
    }

    return page;
  }
}

type ReceiptEntry = string | number | WatchSteerPrefix["turnEnds"][number];

const entryBytes = (text: string, receipt?: ReceiptEntry) =>
  encodedBytes(text) + (receipt === undefined ? 0 : Buffer.byteLength(JSON.stringify(receipt))) + 8;

const clipStatus = (text: string, limit: number, released = false) => {
  if (encodedBytes(text) <= limit) return text;

  const marker = released
    ? "\nEarlier graph history was cut to fit."
    : "\nMore graph history is in status.";

  let low = 0;
  let high = Math.min(text.length, Math.max(0, limit));

  if (encodedBytes(marker) > limit) return "";

  while (low < high) {
    const end = Math.ceil((low + high) / 2);

    if (encodedBytes(text.slice(0, end) + marker) <= limit) low = end;
    else high = end - 1;
  }

  return text.slice(0, low) + marker;
};

interface PageInput {
  readonly pending: ReturnType<typeof watchPending>;
  readonly recovery: ReturnType<typeof recoveryPrefix>;
  readonly message: (id: TurnId) => string | undefined;
  readonly status: string;
  readonly steered: boolean;
  /** Completion Lead dismissals (ADR 0146): reserved in the budget and shown on the final page. */
  readonly leadDismissed?: ReadonlyArray<ListedDismissal> | undefined;
  /** Names another Constellation whose Lead dismissed a record. */
  readonly constellations?: StatusView["constellations"];
  /** The privacy check renderLocalText hands the page; absent reads every author. */
  readonly workerText?: WorkerText | undefined;
}

const oversizedQuestionExcerpt = (text: string) =>
  `${watchMessageExcerpt(text)} [Question text truncated]`;

const questionItems = (record: ConstellationRecord, input: PageInput, budget: PageBudget) => {
  const items = input.pending.questions.map((question) => {
    const key = userQuestionKey(question.attemptId, question.question.id);
    const recovered = input.recovery?.questionKeys.has(key) === true;
    const whole = watchQuestion(record, question, recovered, undefined, input.workerText);

    // Shorten only questions that cannot fit even on a page of their own.
    const text =
      entryBytes(whole, key) > budget.capacity
        ? watchQuestion(record, question, recovered, oversizedQuestionExcerpt, input.workerText)
        : whole;

    return { key, recovered, text };
  });

  return budget.take(items, ({ key, text }) => entryBytes(text, key));
};

const wakeLine = (cause: string, revision: number) => `${cause} (revision ${revision})`;

const recoveredSignalLine = (
  revision: number,
  signal: NavigatorSignal,
  released: boolean,
  allow: WorkerText | undefined
) => {
  const text = watchSignalText(signal, released, allow);

  return text === undefined
    ? `- ${wakeLine(signal.cause, revision)}`
    : `- ${signal.cause}:\n${text}`;
};

const signalItems = (input: PageInput, budget: PageBudget) => {
  const released = input.pending.final !== null;

  const items = input.pending.signals.map(([revision, signal]) => ({
    revision,
    signal,
    recovered: input.recovery?.signalRevisions.has(revision) === true,
  }));

  const ordered = [
    ...items.filter(({ signal }) => signal.cause === "apparent user question"),
    ...items.filter(({ signal }) => signal.cause !== "apparent user question"),
  ];

  return budget.take(ordered, ({ revision, signal }) =>
    entryBytes(recoveredSignalLine(revision, signal, released, input.workerText), revision)
  );
};

const turnItems = (record: ConstellationRecord, input: PageInput, budget: PageBudget) => {
  const items = input.pending.turnEnds.map((end) => ({
    end,
    reply: record.watch?.pending.get(end.turnId)?.reply === true,
    recovered: input.recovery?.turnIds.has(end.turnId) === true,
    text: watchMessageExcerpt(input.message(end.turnId)?.trim() ?? ""),
  }));

  const selected = budget.take(
    [...items.filter(({ reply }) => reply), ...items.filter(({ reply }) => !reply)],
    ({ end, text }) => entryBytes(replyLine(end.turnId, text), end)
  );

  const ids = new Set(selected.map(({ end }) => end.turnId));

  return items.filter(({ end }) => ids.has(end.turnId));
};

const replyLine = (id: TurnId, text: string) =>
  `Lead reply (${frameText(watchMessageExcerpt(id), "inline")}):\n${text === "" ? "The Lead ended without a message." : frameText(text)}`;

const contextQuestions = (record: ConstellationRecord, input: PageInput, budget: PageBudget) => {
  const owed = new Set(
    input.pending.questions.map((q) => userQuestionKey(q.attemptId, q.question.id))
  );

  const context = record.graph.openQuestions.filter(
    (q) => q.question.to === "user" && !owed.has(userQuestionKey(q.attemptId, q.question.id))
  );

  return budget.take(
    context.map((q) => watchQuestion(record, q, false, watchMessageExcerpt, input.workerText)),
    (text) => entryBytes(text)
  );
};

export const watchPage = (record: ConstellationRecord, input: PageInput) => {
  const { pending, recovery, steered } = input;
  const released = pending.final !== null;

  const recoveryHeader =
    recovery === undefined
      ? ""
      : `Navigator delivery ${watchMessageExcerpt(`${record.graph.id}:${recovery.revision}`)}: redelivered after a Daemon restart; ignore if already seen.`;

  const finalDismissals = released
    ? leadDismissalLines(input.leadDismissed ?? [], "", leadNamesOf(input))
    : [];

  const scaffold = watchPrompt(record, {
    leadTurns: pending.turnEnds.length,
    lastMessage: "",
    status: "",
    steered,
    final: true,
    questionLines: [],
    leadDismissals: finalDismissals,
    workerText: input.workerText,
  });

  // Reserve space for headings, wake labels and separators that vary with the selected entries.
  const budget = new PageBudget(
    WATCH_PROMPT_BYTES - encodedBytes(scaffold) - encodedBytes(recoveryHeader) - 4096
  );

  const questions = questionItems(record, input, budget);
  const signals = signalItems(input, budget);
  const turns = turnItems(record, input, budget);

  const context = contextQuestions(record, input, budget);

  const more =
    questions.length < pending.questions.length ||
    signals.length < pending.signals.length ||
    turns.length < pending.turnEnds.length;

  const final = released && !more;
  const fresh = turns.filter(({ recovered }) => !recovered);
  const latest = fresh.findLast(({ text }) => text !== "");

  const recoveredLines = [
    ...questions.filter(({ recovered }) => recovered).map(({ text }) => `- ${text}`),
    ...signals
      .filter(({ recovered }) => recovered)
      .map(({ revision, signal }) =>
        recoveredSignalLine(revision, signal, released, input.workerText)
      ),
    ...turns
      .filter(({ recovered }) => recovered)
      .map(({ end, text }) => `- ${replyLine(end.turnId, text)}`),
  ];

  const said = {
    leadTurns: fresh.length,
    lastMessage: latest?.text ?? "",
    questionLines: [
      ...questions.filter(({ recovered }) => !recovered).map(({ text }) => text),
      ...context,
    ],
    signals: signals.filter(({ recovered }) => !recovered).map(({ signal }) => signal),
    signalLines: signals.flatMap(({ recovered, revision, signal }) =>
      !recovered && signal.text === undefined ? [wakeLine(signal.cause, revision)] : []
    ),
    replyLines: fresh
      .filter((turn) => turn.reply && turn !== latest)
      .map(({ end, text }) => replyLine(end.turnId, text)),
    leadDismissals: final ? finalDismissals : [],
    released,
    steered,
    final,
    workerText: input.workerText,
  };

  const render = (status: string) => {
    const summary = watchPrompt(record, { ...said, status });

    return recovery === undefined
      ? summary
      : [
          recoveryHeader,
          ...recoveredLines,
          "",
          "New items and current status (not covered by the restart marker):",
          summary,
        ].join("\n");
  };

  const bytesLeft = WATCH_PROMPT_BYTES - encodedBytes(render("")) - 2;

  const prefix: WatchSteerPrefix = {
    snapshotRevision: record.graph.revision,
    turnEnds: turns.map(({ end }) => end),
    questionKeys: questions.map(({ key }) => key),
    signalRevisions: signals.map(({ revision }) => revision),
  };

  const status = `Graph status (context):\n${frameText(input.status)}`;

  return { prefix, prompt: render(clipStatus(status, bytesLeft, released)), more, final };
};

export type WatchPage = ReturnType<typeof watchPage>;

/** Render the page under the writer's privacy check; the last render is the one admitted. */
export const renderWatchPage = Effect.fnUntraced(function* (
  recipient: SessionId,
  protect: ProtectTransfer,
  render: (allow: WorkerText) => WatchPage
) {
  let page: WatchPage | undefined;

  yield* renderLocalText(recipient, protect, (allow) => {
    page = render(allow);

    return page.prompt;
  });

  return page ?? render(() => false);
});
