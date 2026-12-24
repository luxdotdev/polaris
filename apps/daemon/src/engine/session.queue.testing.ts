/** Queued Turns on the real Engine for the session graph (session.graph.slow.test.ts). */
import {
  Command,
  FeedbackBatch,
  PersonId,
  Share,
  ShareId,
  SharePerson,
  ShareTarget,
} from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { ShareBook } from "../shares/identities.ts";
import { type ModelOptions, SESSION } from "./session.testing.ts";

const share = new Share({
  id: ShareId.make("share-model"),
  target: ShareTarget.cases.Session.make({ sessionId: SESSION }),
  issuer: "https://accounts.example",
  person: new SharePerson({
    id: PersonId.make("person-model"),
    login: "ana",
    name: "Ana",
    avatarUrl: null,
    commitEmail: null,
  }),
  role: "contributor",
  grant: ["read", "comment", "approve", "turn"],
  createdAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2999-01-01T00:00:00.000Z",
  revokedAt: null,
});

/** The Host's Shares: one live Share of the session, or none. */
export const modelShares = ({ queues }: ModelOptions) =>
  Layer.succeed(ShareBook)({
    all: Effect.succeed(queues === "shared" ? [share] : []),
    bind: () => {},
  });

/** What the `queue` Step sends. */
export const queueCommand = ({ queues }: ModelOptions): Command =>
  queues === "feedback"
    ? Command.cases.SendFeedback.make({
        sessionId: SESSION,
        feedback: new FeedbackBatch({ message: "model", comments: [] }),
        attachments: [],
      })
    : Command.cases.SendTurn.make({
        sessionId: SESSION,
        prompt: "model",
        attachments: [],
        queue: true,
      });
