export const LEAD_REASK_NOTE =
  "Re-ask the user with `ask`. Put lettered or numbered choices in `ask`, not in your Turn text.";

const FENCE = /^(`{3,}|~{3,})/;

function* proseLines(text: string) {
  let fence = "";

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const marker = FENCE.exec(line)?.[0];

    if (fence !== "") {
      if (marker === line && marker.startsWith(fence)) fence = "";
    } else if (marker !== undefined) {
      fence = marker;
    } else {
      yield line.replaceAll(/\*\*|__/g, "");
    }
  }
}

const QUESTION_START =
  /^(?:who|what|which|when|where|why|how|do|does|did|is|are|was|were|can|could|would|will|should|shall|may|have|has)\b/i;

const DECISION_QUESTION =
  /^(?:which|(?:(?:what|how|where|when) )?(?:should|shall) (?:i|we)|(?:can|may) i|any (?:preferences?|objections?))\b/i;

const addressesUser = (line: string) =>
  line.split(/(?<=[.!?])\s+/).some((sentence) => {
    const question = sentence.replace(/^(?:[-*+]|#+)\s+/, "");

    return (
      question.endsWith("?") &&
      (DECISION_QUESTION.test(question) ||
        (QUESTION_START.test(question) && /\b(?:you|your)\b/i.test(question)))
    );
  });

const LABEL =
  /^(?:[-*+]\s+)?(?:(option)\s+)?(?:\(([a-z]|\d+)\)|([a-z]|\d+)(?:[.):]|(?=\s*[-–—])))(?:\s*[-–—]\s+|\s+)(.+)$/i;

const INLINE_LABEL =
  /(?:(,\s*(?:or\s+)?|\bor\s+)|(?<!\S))(?:\(([a-z]|\d+)\)|([a-z]|\d+)[.)])(?=\s+\S)/gi;

const optionLabel = (raw: string) => {
  const lettered = /^[a-z]$/i.test(raw);

  return { lettered, label: lettered ? raw.toLowerCase().charCodeAt(0) : Number(raw) };
};

const inlineChoice = (line: string) => {
  let previous: ReturnType<typeof optionLabel> | undefined;
  let previousEnd = 0;

  for (const match of line.matchAll(INLINE_LABEL)) {
    const [, separator, paren, bare] = match;
    const entry = optionLabel(paren ?? bare ?? "");

    if (
      (separator !== undefined || !entry.lettered) &&
      previous?.lettered === entry.lettered &&
      previous.label !== entry.label &&
      line.slice(previousEnd, match.index).trim() !== ""
    )
      return true;
    previous = entry;
    previousEnd = match.index + match[0].length;
  }

  return false;
};

const CHOICE_CONTEXT = /\b(?:options?|alternatives?|choose|pick|preferences?)\b/i;

const STATUS_CONTEXT =
  /^(?:#{1,6}\s+)?(?:progress|status|summary|what changed|changes|checks|testing|next steps|remaining work|implementation plan|done)\b/i;

const STATUS_ITEM =
  /^(?:added|changed|completed|deployed|fixed|implemented|merged|passed|removed|ran|updated|verified)\b|\b(?:complete|completed|done|in progress|in review|pending|blocked|passing|passed|failed|green|skipped)[.!]?$/i;

const NEXT_STEPS = /^(?:#{1,6}\s+)?next steps\b/i;

const ALTERNATIVE = /^(?:or|alternatively|instead)\b|\binstead[.!]?$/i;

const ACT_NOW = /\b(?:now|today|immediately)[.!]?$/i;

const HOLD = /^(?:wait(?!\s+for\s+(?:it|them)\b)|pause|hold off|defer|postpone)\b/i;

const nextStepChoice = (first: string, second: string) =>
  !STATUS_ITEM.test(first) &&
  !STATUS_ITEM.test(second) &&
  (ALTERNATIVE.test(second) ||
    (ACT_NOW.test(first) && HOLD.test(second)) ||
    (HOLD.test(first) && ACT_NOW.test(second)));

const option = (line: string, context: string) => {
  const match = LABEL.exec(line);

  if (match === null) return null;
  const [, explicit, paren, bare, body = ""] = match;
  const label = optionLabel(paren ?? bare ?? "");

  return {
    body,
    ...label,
    choice:
      label.lettered ||
      explicit !== undefined ||
      CHOICE_CONTEXT.test(context) ||
      (!STATUS_CONTEXT.test(context) && !STATUS_ITEM.test(body)),
  };
};

const detect = (text: string, questions: boolean): boolean => {
  let context = "";
  let previous: ReturnType<typeof option> = null;

  for (const line of proseLines(text)) {
    if ((questions && addressesUser(line)) || inlineChoice(line)) return true;

    if (line === "") continue;
    const entry = option(line, context);

    if (entry === null) context = line;

    if (
      previous !== null &&
      entry !== null &&
      previous.lettered === entry.lettered &&
      previous.label !== entry.label &&
      ((previous.choice && entry.choice) ||
        (NEXT_STEPS.test(context) && nextStepChoice(previous.body, entry.body)))
    )
      return true;
    previous = entry;
  }

  return false;
};

/** Best-effort detection of choices or a question that asks the user for a decision. */
export const isProseUserQuestion = (text: string): boolean => detect(text, true);

export const hasProseChoices = (text: string): boolean => detect(text, false);
