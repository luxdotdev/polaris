/**
 * The crash prompt (DESIGN.md, Feedback, F3; ADR 0150): main decides when, this draws the toast.
 * Neutral glyph, no failed colour; "Tell us" opens the Feedback dialog with the Crash Signature.
 */
import { formatCrashSignature } from "@polaris/feedback/crashSignature";
import { PixelPolarisIcon, PixelServerIcon, showToast } from "@polaris/ui";
import type { PolarisApi } from "../../../shared/api.ts";
import type { CrashPrompt } from "../../../shared/crashPrompt.ts";
import { openFeedback } from "../store.ts";

/** Long enough to read and decide; it never blocks anything. */
export const CRASH_PROMPT_DURATION_MS = 20_000;

/** The toast's words for a crash; `kicker` follows "Polaris · " in mono. */
export const crashPromptCopy = (prompt: CrashPrompt) => ({
  title:
    prompt.process === "daemon"
      ? `The daemon on ${prompt.hostLabel} stopped`
      : "The Desktop App hit an error",
  message:
    prompt.process === "daemon"
      ? "Polaris restarted it. If you tell us what you were doing, we can fix it sooner."
      : "If you tell us what you were doing, we can fix it sooner.",
  kicker:
    `crash ${formatCrashSignature(prompt.signature)}` +
    (prompt.crashReports === undefined ? "" : ` · telemetry ${prompt.crashReports ? "on" : "off"}`),
});

export const showCrashPrompt = (
  prompt: CrashPrompt,
  optOut: () => void,
  duration = CRASH_PROMPT_DURATION_MS
) => {
  const copy = crashPromptCopy(prompt);

  return showToast({
    source: "starlight",
    icon:
      prompt.process === "daemon" ? <PixelServerIcon size={16} /> : <PixelPolarisIcon size={16} />,
    title: copy.title,
    message: copy.message,
    time: copy.kicker,
    duration,
    action: {
      label: "Tell us",
      onAction: () =>
        openFeedback({ crashSignature: prompt.signature, crashOrigin: prompt.origin }),
    },
    secondaryAction: { label: "Don't ask about crashes", onAction: optOut },
  });
};

/** Shows each prompt main sends; "Don't ask about crashes" is saved by main. */
export const connectCrashPrompts = (api: Pick<PolarisApi, "onAppEvent" | "request">) =>
  api.onAppEvent((event) => {
    if (event.kind !== "crash-prompt") return;
    showCrashPrompt(event.prompt, () => void api.request("crashPrompt.optOut", {}));
  });
