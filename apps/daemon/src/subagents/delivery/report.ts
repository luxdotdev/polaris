import { Actor, type AgentSession, harnessEntry, type Turn, TurnItem } from "@polaris/protocol";
import { Match } from "effect";
import { readReplyCall, replySlice } from "../../mcp/sessions/replyPage.ts";
import { unconfirmedStop, userStop } from "../stopNotice.ts";
import { isSubagentSendTurn } from "./attribution.ts";

export const REPORT_LIMIT = 16_000;

export const PRIVATE_REPORT_WITHHELD = "Private subagent details were withheld.";

export interface Report {
  readonly name: string;
  readonly turn: Turn;
  readonly heading: string;
  readonly message: string;
  readonly guidance: string;
}

const elapsed = (turn: Turn) => {
  const seconds = Math.max(
    0,
    Math.round((Date.parse(turn.endedAt ?? turn.startedAt) - Date.parse(turn.startedAt)) / 1000)
  );

  if (seconds < 60) return `${seconds}s`;

  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;

  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
};

const modelLabel = (model: Turn["model"]) => {
  if (model === null) return "default model";
  const gemini = /^gemini-(\d+)-(neon|carbon|hydrogen)(?:-(?:low|medium|high|xhigh))?$/.exec(model);
  const tier = gemini?.[2];

  return tier === undefined
    ? model
    : `Gemini ${gemini?.[1]} ${tier[0]?.toUpperCase()}${tier.slice(1)}`;
};

const singleLine = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 480);

const userGuidance = (name: string, turn: Turn, items: ReadonlyArray<TurnItem>) => {
  const messages = items.flatMap((item) => {
    if (!TurnItem.guards.UserMessage(item)) return [];

    const message = item.text.trim() || (item.attachments?.length ? "[Attachments]" : "");

    return message === "" ? [] : [message];
  });

  if (
    turn.index > 0 &&
    turn.actor != null &&
    !Actor.guards.RemoteAgent(turn.actor) &&
    !isSubagentSendTurn(turn.id)
  ) {
    const prompt = turn.prompt.trim() || (turn.attachments.length > 0 ? "[Attachments]" : "");

    if (prompt !== "") messages.unshift(prompt);
  }

  return messages.length === 0 ? "" : `The user sent ${name}:\n${messages.join("\n\n")}`;
};

export const buildReport = (
  session: AgentSession,
  turn: Turn,
  items: ReadonlyArray<TurnItem>,
  allowed: boolean
): Report | null => {
  const name = session.subagent?.name;

  if (name === undefined || turn.status === "working") return null;
  const harness = (harnessEntry(session.harness)?.name ?? session.harness).replace(/ CLI$/, "");
  const heading = `${name} (${modelLabel(turn.model).slice(0, 200)}, ${harness}) finished in ${elapsed(turn)}:`;

  if (!allowed) return { name, turn, heading: "", message: PRIVATE_REPORT_WITHHELD, guidance: "" };
  const final = items.findLast(TurnItem.guards.AssistantMessage)?.text.trim();
  const reason = items.findLast(TurnItem.guards.Error)?.message;

  const pending = session.subagent?.stopPending === true;

  const message = Match.value(turn.status).pipe(
    Match.when(
      "completed",
      () =>
        final ||
        (pending ? "The turn ended without a report." : `${name} finished without a report.`)
    ),
    Match.when("failed", () => `${name} failed: ${singleLine(reason || "the Turn failed")}`),
    Match.when("interrupted", () =>
      pending
        ? `${name}'s turn was interrupted.`
        : `${name} stopped: ${singleLine(reason || "the Turn was interrupted")}`
    ),
    Match.exhaustive
  );

  return {
    name,
    turn,
    heading: pending
      ? `${unconfirmedStop(name)} ${userStop}`
      : turn.status === "completed"
        ? heading
        : "",
    message,
    guidance: userGuidance(name, turn, items),
  };
};

export const renderReport = (
  { turn, heading, message, guidance }: Report,
  limit = REPORT_LIMIT
) => {
  const sections = [heading, message, guidance];
  const fit = sections.filter(Boolean).join("\n\n");

  if (fit.length <= limit) return fit;
  const prefix = "Report shortened. Read the rest with ";
  const reserve = prefix.length + readReplyCall(turn.sessionId, turn.id, message.length).length + 1;
  const room = Math.max(0, limit - heading.length - reserve - 6);
  const guidanceRoom = Math.min(guidance.length, Math.floor(room / 4));
  const shown = replySlice(message, 0, room - guidanceRoom).trimEnd();

  const next =
    turn.status === "completed" && shown.length < message.length
      ? readReplyCall(turn.sessionId, turn.id, shown.length)
      : `read_history { session: ${JSON.stringify(turn.sessionId)}, turn: ${JSON.stringify(turn.id)} }`;

  return [heading, shown, replySlice(guidance, 0, guidanceRoom).trimEnd(), `${prefix}${next}.`]
    .filter(Boolean)
    .join("\n\n");
};
