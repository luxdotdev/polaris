import { TerminalCompletionError } from "@polaris/protocol";

export const failed = () => new TerminalCompletionError({ message: "Generator could not be run" });

export const notRetired = () =>
  new TerminalCompletionError({ message: "Generator could not retire" });

export const timedOut = () => new TerminalCompletionError({ message: "Generator timed out" });

export const interrupted = () =>
  new TerminalCompletionError({ message: "Generator was interrupted" });

export const abortError = (signal: AbortSignal) =>
  signal.reason instanceof TerminalCompletionError ? signal.reason : interrupted();
