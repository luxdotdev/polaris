/**
 * Claude's own word on why a Turn failed: stopped at a usage limit (a `rate_limit_event` whose
 * status is `rejected`, with its reset, or `error: "rate_limit"`), or its sign-in refused
 * (`error: "authentication_failed"`, ENG-1153).
 */
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { isoFromEpochSeconds } from "../limits/claude.ts";

export interface UsageLimitHint {
  readonly resetsAt: string | null;
}

/** One session's watch; `take` hands a failed Turn's hints over and clears them. */
export const usageLimitWatch = () => {
  let hint: UsageLimitHint | undefined;
  let signInRefused = false;

  return {
    onMessage: (message: SDKMessage) => {
      if (message.type === "rate_limit_event" && message.rate_limit_info.status === "rejected")
        hint = { resetsAt: isoFromEpochSeconds(message.rate_limit_info.resetsAt ?? null) };
      else if (message.type === "assistant" && message.error === "rate_limit")
        hint = { resetsAt: hint?.resetsAt ?? null };
      else if (message.type === "assistant" && message.error === "authentication_failed")
        signInRefused = true;
    },
    take: (status: "completed" | "interrupted" | "failed") => {
      const failed = status === "failed";

      const taken = {
        limit: failed ? hint : undefined,
        signInRefused: failed && signInRefused ? (true as const) : undefined,
      };

      hint = undefined;
      signInRefused = false;

      return taken;
    },
  };
};
