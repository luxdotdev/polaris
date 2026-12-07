/**
 * A Navigator over the Lead (ADR 0124), for the `navigator*` scenes: its session and chat, and
 * the Lead as the Navigator started it. Synthetic names only.
 */
import { SessionId, Starter, Turn, TurnId, TurnItem } from "@polaris/protocol";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { leadSession, session } from "./sessions.ts";

export const NAVIGATOR = SessionId.make("s-navigator");

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

export const navigatorSession = session(NAVIGATOR, {
  harness: "claude",
  model: "opus",
  title: "Ship Constellations v1",
  state: "idle",
  turnCount: 3,
  createdAt: ago(130),
});

/** The Lead as `plan start` under a Navigator makes it: started by the Navigator's session. */
export const navigatedLead = session(leadSession.id, {
  harness: leadSession.harness,
  model: leadSession.model,
  title: leadSession.title,
  turnCount: leadSession.turnCount,
  contextUsage: leadSession.contextUsage,
  createdAt: leadSession.createdAt,
  starter: Starter.cases.AgentSession.make({ sessionId: NAVIGATOR }),
});

export const navigatorModel = (): SessionModel => ({
  // SAFETY: preview sequences only need to be numbers.
  sequence: 12 as SessionModel["sequence"],
  synchronized: true,
  session: navigatorSession,
  pendingApprovals: [],
  turns: [
    {
      turn: new Turn({
        id: TurnId.make("t-nav-1"),
        sessionId: NAVIGATOR,
        index: 1,
        prompt: "Ship Constellations v1. Keep the chat quiet; tell me when you need a decision.",
        attachments: [],
        model: null,
        effort: null,
        status: "completed",
        checkpointBefore: null,
        checkpointAfter: null,
        startedAt: ago(125),
        endedAt: ago(124),
      }),
      items: [
        TurnItem.cases.AssistantMessage.make({
          id: "nav-m1",
          text: "Started the constellation with a lead. I'll watch it and only interrupt you for decisions.",
        }),
      ],
      live: new Map(),
      subagents: [],
    },
  ],
});
