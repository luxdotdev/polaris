import { createHmac } from "node:crypto";
import {
  FEEDBACK_ACCOUNT_RATE_LIMIT_PER_HOUR,
  FEEDBACK_ANONYMOUS_RATE_LIMIT_PER_HOUR,
  type FeedbackId,
  type StoredFeedbackSender,
} from "@polaris/feedback";
import { sourceIdentity, type LimitStore } from "../../../email/_lib/limiter";
import { newFeedbackId, saveFeedback, type FeedbackBucket } from "../../_lib/store";
import { lookupBundle, saveBundle } from "../../_lib/store/bundles";
import { verifyStatement } from "./account";
import { failure, invalid, unavailable } from "./http";
import { parseBundle, parseFeedback } from "./parse";

export interface Intake {
  bucket: FeedbackBucket;
  limits: LimitStore;
  secret: string;
  start: (id: FeedbackId) => Promise<void>;
}

async function admit(live: Intake, request: Request, sender: StoredFeedbackSender) {
  const source = sourceIdentity(request.headers, true);

  if (!source) return unavailable();
  const account = sender.kind === "account";
  const principal = account ? `account:${sender.personId}` : `source:${source.host}`;
  const scope = createHmac("sha256", live.secret).update(principal).digest("hex");

  const max = account
    ? FEEDBACK_ACCOUNT_RATE_LIMIT_PER_HOUR
    : FEEDBACK_ANONYMOUS_RATE_LIMIT_PER_HOUR;

  const { count } = await live.limits.increment(`polaris:feedback:v1:${scope}`, 3600000);

  if (count > max)
    return failure(429, {
      code: "rate_limited",
      error: "Too many Feedback requests.",
      fix: "Try again in an hour.",
      retryAfterSeconds: 3600,
    });

  return scope;
}

export function routes(live: Intake | null, now = Date.now, verify = verifyStatement) {
  const identify = async (statement: string | null): Promise<StoredFeedbackSender | null> =>
    statement === null ? { kind: "anonymous" } : verify(statement);

  return {
    async feedback(request: Request) {
      try {
        const time = now();
        const data = await parseFeedback(request, time);

        if (data instanceof Response) return data;

        const sender = await identify(
          data.sender.kind === "account" ? data.sender.statement : null
        );

        if (!sender) return invalid();
        const receivedAt = new Date(time).toISOString();
        const id = newFeedbackId(receivedAt);

        if (live) {
          const scope = await admit(live, request, sender);

          if (scope instanceof Response) return scope;

          const diagnostics = data.diagnostics
            ? await lookupBundle(live.bucket, scope, data.diagnostics, receivedAt)
            : null;

          await saveFeedback(live.bucket, data, sender, diagnostics, receivedAt, id);
          await live.start(id);
        }

        return Response.json({ id }, { status: 202, headers: { "cache-control": "no-store" } });
      } catch {
        return unavailable();
      }
    },
    async diagnostics(request: Request, id: string) {
      try {
        const parsed = await parseBundle(request, id);

        if (parsed instanceof Response) return parsed;
        const sender = await identify(request.headers.get("feedback-statement"));

        if (!sender) return invalid();

        if (live) {
          const scope = await admit(live, request, sender);

          if (scope instanceof Response) return scope;

          if (
            !(await saveBundle(
              live.bucket,
              scope,
              parsed.ref,
              new Date(now()).toISOString(),
              parsed.text
            ))
          )
            return invalid();
        }

        return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
      } catch {
        return unavailable();
      }
    },
  };
}
