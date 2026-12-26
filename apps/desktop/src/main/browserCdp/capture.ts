/**
 * An agent's `Page.captureScreenshot` (ENG-1851). Chromium can't cancel one, and keeps the
 * display awake until it settles, even with the debugger detached. So the tab is kept drawing
 * and attached until then, however long the agent waits; past the timeout the agent gets an error.
 */
import type { CdpJson } from "@polaris/protocol";
import type { DebuggerHub } from "./hub.ts";

export const CAPTURE_METHOD = "Page.captureScreenshot";

/** Under the 30 s agent-browser waits, so the agent reads why its screenshot failed. */
export const CAPTURE_TIMEOUT_MS = 20_000;

export interface CaptureInput {
  readonly hub: DebuggerHub;
  readonly params: CdpJson;
  /** The frame's session under the tab, when the capture is of one. */
  readonly nested: string | undefined;
  /** Keeps the tab drawing until released (`CdpTabs.keepDrawing`). */
  readonly keepDrawing: () => () => void;
  readonly timeoutMs: number;
}

export const capture = async (input: CaptureInput): Promise<CdpJson> => {
  const { hub, params, nested, keepDrawing, timeoutMs } = input;
  const stopDrawing = keepDrawing();
  const letGo = hub.hold();
  const shot = hub.send(CAPTURE_METHOD, params, nested);

  const settled = () => {
    clearTimeout(timer);
    stopDrawing();
    letGo();
  };

  const timedOut = Promise.withResolvers<never>();

  const timer = setTimeout(() => {
    // A script that never yields is what keeps a drawing tab from a frame; ending it frees both.
    for (const session of new Set([undefined, nested]))
      void hub.send("Runtime.terminateExecution", {}, session).catch(() => undefined);
    timedOut.reject(
      new Error(
        `The tab drew nothing for ${timeoutMs / 1000} s, so there is no screenshot. Its page may be busy or showing a dialog.`
      )
    );
  }, timeoutMs);

  void shot.then(settled, settled);

  return Promise.race([shot, timedOut.promise]);
};
