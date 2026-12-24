/** Renderer-local crash details and the structured signal sent to main. */
import { crashSignatureFromStack } from "@polaris/feedback/crashSignature";
import { scrubCrashStack } from "@polaris/telemetry/crash";
import {
  clip,
  CRASH_MESSAGE_MAX,
  CRASH_STACK_MAX,
  type RendererCrashDetails,
  type RendererCrashKind,
} from "../../../shared/crash.ts";
import { rawBridge } from "../bridge.ts";
import type { PolarisApi } from "../../../shared/api.ts";

export interface Described {
  readonly message: string;
  readonly stack?: string;
}

const text = (cause: unknown) => {
  try {
    return String(cause);
  } catch {
    return "an unprintable value";
  }
};

/** What a thrown value says: an Error's message and stack, anything else as text. */
export const describe = (cause: unknown): Described => {
  if (!(cause instanceof Error)) return { message: `Non-error thrown: ${text(cause)}` };

  const message = cause.message === "" ? cause.name : cause.message;

  return cause.stack === undefined ? { message } : { message, stack: cause.stack };
};

/** A report while it's built, optional fields added only when present. */
type CrashDraft = { -readonly [K in keyof RendererCrashDetails]: RendererCrashDetails[K] };

export interface CrashContext {
  readonly pane?: string;
  readonly componentStack?: string;
}

export const crashReport = (
  kind: RendererCrashKind,
  cause: unknown,
  context: CrashContext = {}
): RendererCrashDetails => {
  const described = describe(cause);

  const report: CrashDraft = {
    kind,
    message: clip(described.message, CRASH_MESSAGE_MAX),
  };

  if (context.pane !== undefined) report.pane = clip(context.pane, 64);

  if (described.stack !== undefined) report.stack = clip(described.stack, CRASH_STACK_MAX);

  if (context.componentStack !== undefined && context.componentStack !== "") {
    report.componentStack = clip(context.componentStack, CRASH_STACK_MAX);
  }

  return report;
};

export type CrashReporter = (report: RendererCrashDetails) => void;

const preload = (): Pick<PolarisApi, "reportCrash"> | null => rawBridge();

/** The stack after its `Name: message` header, or null: a Host's error text can hold fake frames. */
const framesAfterMessage = (stack: string, message: string): string | null => {
  const at = message.length >= CRASH_MESSAGE_MAX ? -1 : stack.indexOf(message);

  return at < 0 || stack.slice(0, at).includes("\n") ? null : stack.slice(at + message.length);
};

/** To main's crash log; previews and tests, with no preload, drop it. */
export const reportCrash: CrashReporter = (report) => {
  try {
    // The console sink already records this browser noise once.
    if (/^(Non-error thrown: )?ResizeObserver loop/.test(report.message)) return;
    const { kind, message, stack } = report;

    const externalFrames =
      stack === undefined || message.length >= CRASH_MESSAGE_MAX
        ? 0
        : scrubCrashStack({ stack, message }, () => null).length;

    const frames = stack === undefined ? null : framesAfterMessage(stack, message);

    const signature =
      frames === null
        ? null
        : crashSignatureFromStack(
            frames.replace(/(\bat |\()app:\/\/polaris\/assets\//g, "$1/out/renderer/assets/")
          );

    preload()?.reportCrash?.(
      signature === null ? { kind, externalFrames } : { kind, externalFrames, signature }
    );
  } catch {
    // Reporting must never be what crashes the window.
  }
};

/** "Copy details": the title, the message, then the stacks, for a bug report. */
export const crashDetails = (title: string, report: RendererCrashDetails) =>
  [
    title,
    report.message,
    report.stack,
    report.componentStack === undefined ? undefined : `Components:${report.componentStack}`,
  ]
    .filter((part) => part !== undefined)
    .join("\n\n");
