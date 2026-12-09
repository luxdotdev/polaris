import { LogbookEntry } from "@polaris/protocol";
import { Match, Predicate } from "effect";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { logbookEntrySources } from "../logbookSources.ts";
import { hasClaimText } from "../claimText.ts";
import {
  allowsSources,
  claimMetadata,
  PRIVATE_WORKER_TEXT,
  sourcedText,
  type WorkerText,
  withheldQuestion,
} from "../statusPrivacy.ts";
import type { LogbookEvent } from "./fold.ts";

const hidden = (entry: LogbookEntry): LogbookEntry => {
  const text = PRIVATE_WORKER_TEXT;
  const E = LogbookEntry.cases;

  return Match.value(entry).pipe(
    Match.tag("Claim", (entry) =>
      E.Claim.make({ ...entry, text, claim: claimMetadata(entry.claim) })
    ),
    Match.tag("Question", (entry) =>
      E.Question.make({ ...entry, text, question: withheldQuestion(entry.question) })
    ),
    Match.tag("Message", (entry) => E.Message.make({ ...entry, text })),
    Match.tag("Progress", (entry) => E.Progress.make({ ...entry, text })),
    Match.tag("Note", (entry) => E.Note.make({ ...entry, text })),
    Match.tag("Answer", (entry) => E.Answer.make({ ...entry, text })),
    Match.tag("Inspection", (entry) => E.Inspection.make({ ...entry, text })),
    Match.tag("Review", (entry) => E.Review.make({ ...entry, text })),
    Match.tag("Lost", (entry) => E.Lost.make({ ...entry, text })),
    Match.orElse((entry) => entry)
  );
};

/** Project a row against the graph that produced it, not today's Lead or Inspector. */
export const projectEntry = (
  allow: WorkerText,
  before: ConstellationRecord,
  after: ConstellationRecord,
  event: LogbookEvent["event"],
  entry: LogbookEntry
): LogbookEntry => {
  if (Predicate.isTagged(entry, "Brief")) {
    const sources = after.taskSources.get(entry.taskId);
    const project = (text: string) => sourcedText(allow, sources?.get(text), text);

    return LogbookEntry.cases.Brief.make({
      ...entry,
      title: project(entry.title),
      text: project(entry.text),
      criteria: entry.criteria.map(project),
    });
  }

  const hasText =
    entry.text !== "" ||
    Predicate.isTagged(entry, "Question") ||
    (Predicate.isTagged(entry, "Claim") && hasClaimText(entry.claim));

  const sources = logbookEntrySources(before, event, entry);

  return allowsSources(allow, sources, hasText) ? entry : hidden(entry);
};
