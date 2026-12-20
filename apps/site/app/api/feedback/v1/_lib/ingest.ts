import {
  diagnosticsStatementBinding,
  feedbackStatementBinding,
  type FeedbackId,
  type StoredFeedbackSender,
} from "@polaris/feedback";
import { newFeedbackId, saveFeedback, type FeedbackBucket } from "../../_lib/store";
import { lookupBundle, saveBundle } from "../../_lib/store/bundles";
import { verifyStatement } from "./account";
import { begin, issueChallenge, type Admission } from "./admission";
import { invalid, unavailable } from "./http";
import { parseBundle, parseFeedback } from "./parse";

export type Intake = Admission &
  (
    | { dry: true }
    | {
        dry?: false;
        bucket: FeedbackBucket;
        start: (id: FeedbackId) => Promise<void>;
      }
  );

export function routes(env: Intake, now = Date.now, verify = verifyStatement) {
  const identify = async (
    statement: string | null,
    binding: string
  ): Promise<StoredFeedbackSender | null> =>
    statement === null ? { kind: "anonymous" } : verify(statement, binding);

  return {
    challenge: (request: Request) => issueChallenge(env, request, now).catch(unavailable),
    async feedback(request: Request) {
      try {
        const attempt = await begin(env, request, now);

        if (attempt instanceof Response) return attempt;
        const { time, challenge, statement } = attempt;
        const data = await parseFeedback(request, time, challenge);

        if (data instanceof Response) return data;
        const { sender: identity, pow: _pow, ...unsigned } = data;

        if ((identity.kind === "account" ? identity.statement : null) !== statement)
          return invalid();
        const sender = await identify(statement, feedbackStatementBinding(unsigned, challenge));

        if (!sender) return invalid();
        const scope = await attempt.consume("feedback", sender);

        if (scope instanceof Response) return scope;
        const receivedAt = new Date(time).toISOString();
        const id = newFeedbackId(receivedAt);

        if (!env.dry) {
          const diagnostics = data.diagnostics
            ? await lookupBundle(env.bucket, scope, data.diagnostics, receivedAt)
            : null;

          await saveFeedback(env.bucket, data, sender, diagnostics, receivedAt, id);
          await env.start(id);
        }

        return Response.json({ id }, { status: 202, headers: { "cache-control": "no-store" } });
      } catch {
        return unavailable();
      }
    },
    async diagnostics(request: Request, id: string) {
      try {
        const attempt = await begin(env, request, now);

        if (attempt instanceof Response) return attempt;
        const { time, challenge, statement } = attempt;
        const parsed = await parseBundle(request, id, challenge, statement);

        if (parsed instanceof Response) return parsed;

        const sender = await identify(
          statement,
          diagnosticsStatementBinding(parsed.ref, challenge)
        );

        if (!sender) return invalid();
        const scope = await attempt.consume("diagnostics", sender);

        if (scope instanceof Response) return scope;

        if (
          !env.dry &&
          !(await saveBundle(
            env.bucket,
            scope,
            parsed.ref,
            new Date(time).toISOString(),
            parsed.text
          ))
        )
          return invalid();

        return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
      } catch {
        return unavailable();
      }
    },
  };
}
