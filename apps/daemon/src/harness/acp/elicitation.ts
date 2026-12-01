/**
 * An agent's form elicitation (`elicitation/create`) as a Polaris question: one question per
 * form field, and the user's decision as the form's content.
 */
import { ApprovalDecision, ApprovalQuestion, QuestionOption } from "@polaris/protocol";
import { Predicate } from "effect";
import type * as P from "./protocol.ts";

interface Choice {
  readonly value: string;
  readonly label: string;
  readonly description: string | null;
}

interface Field {
  readonly key: string;
  readonly property: P.ElicitationProperty;
  readonly choices: ReadonlyArray<Choice>;
}

const YES = "Yes";

const NO = "No";

const titled = (
  options: ReadonlyArray<{ const: string; title: string; description?: string | null | undefined }>
) => options.map((o) => ({ value: o.const, label: o.title, description: o.description ?? null }));

const plain = (values: ReadonlyArray<string>) =>
  values.map((value) => ({ value, label: value, description: null }));

/** A field's choices: its enum (titled or not), an array's items, or yes and no for a boolean. */
const choicesOf = (property: P.ElicitationProperty): ReadonlyArray<Choice> => {
  if (property.type === "boolean") return plain([YES, NO]);

  if (property.type === "array")
    return property.items?.anyOf === undefined
      ? plain(property.items?.enum ?? [])
      : titled(property.items.anyOf);

  return property.oneOf == null ? plain(property.enum ?? []) : titled(property.oneOf);
};

const fieldsOf = (params: P.ElicitationParams): ReadonlyArray<Field> =>
  Object.entries(params.requestedSchema?.properties ?? {}).map(([key, property]) => ({
    key,
    property,
    choices: choicesOf(property),
  }));

/** The request as `ApprovalRequested` carries it: the message, then each field as a question. */
export const elicitationPrompt = (params: P.ElicitationParams) => {
  const fields = fieldsOf(params);

  return {
    kind: "question" as const,
    title: params.message,
    detail: null,
    options: fields.length === 1 ? (fields[0]?.choices.map((c) => c.label) ?? []) : [],
    questions: fields.map(
      ({ key, property, choices }) =>
        new ApprovalQuestion({
          header: property.title ?? key,
          question: property.description ?? property.title ?? key,
          options: choices.map(
            (c) => new QuestionOption({ label: c.label, description: c.description })
          ),
          multiSelect: property.type === "array",
        })
    ),
  };
};

type Value = string | number | boolean | Array<string>;

/** The value a chosen label or typed text stands for; a label the field doesn't offer stays as typed. */
const valueOf = (choices: ReadonlyArray<Choice>, answer: string) =>
  choices.find((c) => c.label === answer || c.value === answer)?.value ?? answer;

const numberOf = (text: string, integer: boolean): number | undefined => {
  const value = Number(text.trim());

  if (text.trim() === "" || !Number.isFinite(value)) return undefined;

  return integer && !Number.isInteger(value) ? undefined : value;
};

/** One field's content from its answers; undefined (left out) when they don't fit its type. */
const answered = (field: Field, answers: ReadonlyArray<string>): Value | undefined => {
  const first = answers[0] ?? "";

  switch (field.property.type) {
    case "array":
      return answers.map((answer) => valueOf(field.choices, answer));
    case "boolean":
      return /^(yes|y|true)$/i.test(first.trim());
    case "number":
      return numberOf(first, false);
    case "integer":
      return numberOf(first, true);
    default:
      return valueOf(field.choices, first);
  }
};

/** Allow fills each field with its default, else its first choice; a boolean without one is yes. */
const allowed = (field: Field): Value | undefined => {
  const fallback = field.property.default;

  if (Predicate.isString(fallback) || Predicate.isNumber(fallback) || Predicate.isBoolean(fallback))
    return fallback;

  if (field.property.type === "boolean") return true;
  const first = field.choices[0]?.value;

  if (first === undefined) return undefined;

  return field.property.type === "array" ? [first] : first;
};

const accept = (
  fields: ReadonlyArray<Field>,
  value: (field: Field, index: number) => Value | undefined
): P.ElicitationResponse => {
  const content: Record<string, Value> = {};

  for (const [index, field] of fields.entries()) {
    const found = value(field, index);

    if (found !== undefined) content[field.key] = found;
  }

  return { action: "accept", content };
};

/** What withdrawing the request answers: the Turn ended or was interrupted. */
export const elicitationCancelled: P.ElicitationResponse = { action: "cancel" };

/**
 * An answer fills each field with its own answer, or every field with the text; Allow takes the
 * defaults; Deny declines.
 */
export const elicitationResponse = (
  params: P.ElicitationParams,
  decision: ApprovalDecision
): P.ElicitationResponse => {
  const fields = fieldsOf(params);

  return ApprovalDecision.match(decision, {
    Allow: () => accept(fields, allowed),
    Answer: ({ text, answers }) =>
      accept(fields, (field, index) => {
        const own = answers?.[index];

        return answered(field, own !== undefined && own.length > 0 ? own : [text]);
      }),
    Deny: (): P.ElicitationResponse => ({ action: "decline" }),
    // Only Secret Requests take Provided, and no Harness asks one: decline.
    Provided: (): P.ElicitationResponse => ({ action: "decline" }),
  });
};
