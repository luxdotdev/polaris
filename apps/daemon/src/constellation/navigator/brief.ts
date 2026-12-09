import type { AgentSession } from "@polaris/protocol";

export const NAVIGATED_LEAD_QUESTIONS =
  "Ask for user decisions with the Polaris ask tool. Never put lettered or numbered choices or a question for the user in your Turn text. Use message with to: navigator for coordination, not for user questions.";

/** The new Lead's first Turn when its Navigator sent no brief: who it answers to, and what to do. */
export const defaultLeadBrief = (name: string, navigator: Pick<AgentSession, "id" | "title">) =>
  [
    `You are the Lead of the Constellation "${name}".`,
    `Your Navigator is the session "${navigator.title}" (${navigator.id}). It started this Constellation, holds the user's intent and reads routine Turns in a digest. For something it needs now, message it with to: navigator.`,
    NAVIGATED_LEAD_QUESTIONS,
    "It sent no brief. Read the Constellation's status, then message your Navigator with to: navigator to ask what to build. Plan no Tasks until it answers.",
  ].join("\n\n");
