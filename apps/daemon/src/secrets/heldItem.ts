/**
 * A running item as Clients may see it (ADR 0089): each snapshot carries the item's whole text so
 * far, which may end inside a live secret, so that tail waits for the next snapshot or the item's end.
 */
import { TurnItem } from "@polaris/protocol";
import { Predicate } from "effect";
import { liveRedaction, shownSoFar } from "./liveRedaction.ts";
import { type Json, mapStrings, startedTail, type TextRedaction } from "./redaction.ts";

/** Text a person or tool wrote, rather than one word such as a status or a block's type. */
const PROSE = /[\s\p{Cc}]/u;

/** A string that is most likely whole: it loses its end only where that visibly starts a secret. */
const wholeButStart = (live: TextRedaction) => (text: string) =>
  text.slice(0, text.length - startedTail(text, live));

const heldOutput = (output: Json, live: TextRedaction): Json =>
  mapStrings(output, (text) => (PROSE.test(text) ? shownSoFar(text) : wholeButStart(live)(text)));

/** `item`, already redacted, without a tail of its text that may begin a live secret. */
export const heldItem = (item: TurnItem): TurnItem => {
  const live = liveRedaction();

  if (live === null) return item;

  if (TurnItem.guards.CommandExecution(item))
    return TurnItem.cases.CommandExecution.make({
      ...item,
      command: wholeButStart(live)(item.command),
      output: shownSoFar(item.output),
    });

  if (TurnItem.guards.AssistantMessage(item))
    return TurnItem.cases.AssistantMessage.make({ ...item, text: shownSoFar(item.text) });

  if (TurnItem.guards.Reasoning(item))
    return TurnItem.cases.Reasoning.make({ ...item, text: shownSoFar(item.text) });

  if (!TurnItem.guards.ToolCall(item)) return item;

  // SAFETY: a TurnItem is plain JSON data, so its open fields hold Json.
  const { input, output } = item as { readonly input: Json; readonly output: Json };

  return TurnItem.cases.ToolCall.make({
    ...item,
    input: mapStrings(input, wholeButStart(live)),
    output: Predicate.isString(output) ? shownSoFar(output) : heldOutput(output, live),
  });
};
