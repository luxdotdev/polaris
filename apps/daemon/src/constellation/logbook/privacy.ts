import { LogbookEntry, type Sequence } from "@polaris/protocol";
import { Match, Predicate } from "effect";
import {
  claimMetadata,
  hasClaimText,
  PRIVATE_WORKER_TEXT,
  type WorkerText,
  withheldQuestion,
} from "../statusPrivacy.ts";
import type { LogbookEvent, LogbookFold } from "./fold.ts";

const hidden = (entry: LogbookEntry): LogbookEntry => {
  const text = PRIVATE_WORKER_TEXT;
  const E = LogbookEntry.cases;

  return Match.value(entry).pipe(
    Match.tag("Claim", (entry) =>
      E.Claim.make({ ...entry, text, claim: claimMetadata(entry.claim) })
    ),
    Match.tag("Question", (entry) =>
      E.Question.make({
        ...entry,
        text,
        question: withheldQuestion(entry.question),
      })
    ),
    Match.tag("Message", (entry) => E.Message.make({ ...entry, text })),
    Match.tag("Progress", (entry) => E.Progress.make({ ...entry, text })),
    Match.tag("Note", (entry) => E.Note.make({ ...entry, text })),
    Match.orElse((entry) => entry)
  );
};

export const projectEntries = (
  allow: WorkerText,
  fold: LogbookFold,
  events: ReadonlyArray<LogbookEvent>,
  entries: ReadonlyArray<LogbookEntry>
) => {
  const sessions = new Map(fold.record?.graph.attempts.map((a) => [a.id, a.sessionId]));

  // An incoming message is filed under the recipient's Attempt, not its author's.
  const peers = new Map(
    events.flatMap(({ sequence, event }) =>
      Predicate.isTagged(event, "PeerMessage") ? [[sequence, event.from] as const] : []
    )
  );

  const source = (id: LogbookEntry["attemptId"], incoming: Sequence | null) => {
    const attempt = incoming === null ? id : peers.get(incoming);

    return attempt == null ? undefined : sessions.get(attempt);
  };

  return entries.map((entry) => {
    if (entry.author !== "worker") return entry;

    const incoming =
      Predicate.isTagged(entry, "Message") && !entry.outgoing ? entry.sequence : null;

    const hasText =
      entry.text !== "" ||
      Predicate.isTagged(entry, "Question") ||
      (Predicate.isTagged(entry, "Claim") && hasClaimText(entry.claim));

    return allow(source(entry.attemptId, incoming), hasText) ? entry : hidden(entry);
  });
};
