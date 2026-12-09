import type { PromptMarkKind } from "../prompt/parse.ts";

type Mark = Exclude<PromptMarkKind, "commandEnd">;

/** Reconnect evidence belongs to the Terminal, not to the feed that delivered a screenful of text. */
export const createPromptRecovery = () => {
  let phase: "connected" | "awaitCommand" | "awaitPrompt" | "awaitInput" = "connected";
  let submissions = 0;
  let trailingInput = false;

  const sent = (data: string) => {
    for (const char of data) {
      trailingInput = char !== "\r" && char !== "\n";

      if (!trailingInput) submissions++;
    }
  };

  const mark = (kind: Mark) => {
    if (kind === "commandStart" && submissions > 0) submissions--;

    if (phase === "connected") return;

    // One command can account for one submission, never for bytes sent after its delimiter.
    if (submissions > 0 || trailingInput) phase = "awaitCommand";
    else if (kind === "commandStart") phase = "awaitPrompt";
    else if (kind === "promptStart" && phase === "awaitPrompt") phase = "awaitInput";
    else if (kind === "inputStart" && phase === "awaitInput") phase = "connected";
    else phase = "awaitCommand";
  };

  return {
    sent,
    mark,
    suspended: () => phase !== "connected",
    suspend: () => {
      phase = "awaitCommand";
    },
  };
};

export type PromptRecovery = ReturnType<typeof createPromptRecovery>;
