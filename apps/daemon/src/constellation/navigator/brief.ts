import type { AgentSession } from "@polaris/protocol";

/** The new Lead's first Turn when its Navigator sent no brief: who it answers to, and what to do. */
export const defaultLeadBrief = (name: string, navigator: Pick<AgentSession, "id" | "title">) =>
  [
    `You are the Lead of the Constellation "${name}".`,
    `Your Navigator is the session "${navigator.title}" (${navigator.id}). It started this Constellation, holds the user's intent and reads your last message when each of your Turns ends.`,
    "It sent no brief. Read the Constellation's status, then end this Turn by asking your Navigator what to build. Plan no Tasks until it answers.",
  ].join("\n\n");
