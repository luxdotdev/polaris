import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { createElement } from "react";
import { render } from "react-email";
import { FeedbackDigestEmail, feedbackDigestSubject } from "../../../../../emails/feedback-digest";
import { readSesConfig, sesConfigProblems, type EmailEnv } from "../../../email/_lib/ses";
import type { SesFactory } from "../../../email/_lib/transport";
import { validEmail } from "../../../email/_lib/validation";
import type { WeeklyDigestData } from "./aggregate";

export const DIGEST_FROM = "noreply@lux.dev";

export type DigestSender = {
  readonly send: (digest: WeeklyDigestData, summary: string) => Promise<void>;
};

export function digestEmailConfigProblems(env: EmailEnv): string[] {
  const problems = sesConfigProblems({ ...env, POLARIS_EMAIL_FROM: DIGEST_FROM });
  const to = env.FEEDBACK_DIGEST_TO?.trim() ?? "";

  if (!validEmail(to)) problems.push("FEEDBACK_DIGEST_TO");

  return problems;
}

/**
 * Sends one weekly Feedback digest from `noreply@lux.dev` to `FEEDBACK_DIGEST_TO`
 * through the existing SES OIDC configuration (`apps/site/app/api/email/_lib/ses.ts`).
 */
export function createDigestSender(
  env: EmailEnv,
  makeClient: SesFactory = (config) => new SESv2Client(config)
): DigestSender | null {
  const recipient = env.FEEDBACK_DIGEST_TO?.trim() ?? "";

  if (!validEmail(recipient)) return null;
  const config = readSesConfig({ ...env, POLARIS_EMAIL_FROM: DIGEST_FROM });

  if (!config) return null;
  const configurationSet = env.POLARIS_EMAIL_CONFIGURATION_SET?.trim();
  const client = makeClient(config);

  return {
    send: async (digest, summary) => {
      const element = createElement(FeedbackDigestEmail, { digest, summary });

      const [html, text] = await Promise.all([
        render(element),
        render(element, { plainText: true }),
      ]);

      await client.send(
        new SendEmailCommand({
          FromEmailAddress: DIGEST_FROM,
          ConfigurationSetName: configurationSet,
          Destination: { ToAddresses: [recipient] },
          Content: {
            Simple: {
              Subject: { Data: feedbackDigestSubject(digest.weekOfLabel), Charset: "UTF-8" },
              Body: {
                Html: { Charset: "UTF-8", Data: html },
                Text: { Charset: "UTF-8", Data: text },
              },
            },
          },
        }),
        { abortSignal: AbortSignal.timeout(10_000) }
      );
    },
  };
}
