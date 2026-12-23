/**
 * Whether Output sits beside Intent or over it (DESIGN.md, Output, Narrow windows), from the
 * lane's own width; and, while it covers Intent, where focus goes and what brings Intent back.
 */
import type { SessionId } from "@polaris/protocol";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  hideOutput,
  isNarrow,
  OutputView,
  outputViewOf,
  setOutputCovers,
  useOutputShown,
} from "../features/session/index.ts";
import { REVEAL_APPROVAL } from "./approvalInView.ts";

/** Whether the lane is too narrow for two columns, following its width; measured before paint. */
const useNarrow = (lane: RefObject<HTMLDivElement | null>) => {
  const [narrow, setNarrow] = useState(false);

  useLayoutEffect(() => {
    const element = lane.current;

    if (element === null) return undefined;

    const measure = () => {
      const next = isNarrow(element.getBoundingClientRect().width);

      setOutputCovers(next);
      setNarrow(next);
    };

    measure();
    const observer = new ResizeObserver(measure);

    observer.observe(element);

    return () => {
      observer.disconnect();
      setOutputCovers(false);
    };
  }, [lane]);

  return narrow;
};

/**
 * Opening the overlay moves focus into it; closing it gives focus back to what had it in the
 * lane, else to the strip. Moving to another session moves no focus.
 */
const useOverlayFocus = (
  key: string,
  covering: boolean,
  lane: RefObject<HTMLDivElement | null>,
  panel: RefObject<HTMLDivElement | null>
) => {
  const last = useRef({ key, covering });
  const before = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const element = lane.current;

    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && panel.current?.contains(event.target) !== true)
        before.current = event.target;
    };

    element?.addEventListener("focusin", onFocus);

    return () => element?.removeEventListener("focusin", onFocus);
  }, [lane, panel]);

  useEffect(() => {
    const was = last.current;

    last.current = { key, covering };

    if (was.key !== key || was.covering === covering) return;

    // preventScroll: the panel is still sliding in, and a focus scroll would shift the shell.
    if (covering) {
      if (panel.current?.contains(document.activeElement) !== true)
        panel.current?.focus({ preventScroll: true });

      return;
    }

    if (document.activeElement !== null && document.activeElement !== document.body) return;

    const back =
      before.current?.isConnected === true
        ? before.current
        : lane.current?.querySelector<HTMLElement>('[data-testid="output-strip"]');

    back?.focus({ preventScroll: true });
  }, [key, covering, lane, panel]);
};

export const useOutputLane = (hostKey: string, workspaceId: string, sessionId: SessionId) => {
  const lane = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(lane);
  const shown = useOutputShown({ hostKey, workspaceId }, sessionId);
  const view = outputViewOf({ shown, narrow });
  const covering = OutputView.$is("Overlay")(view);

  useOverlayFocus(`${hostKey}\u0000${sessionId}`, covering, lane, panel);

  // An approval asked for from elsewhere is under the overlay: close it before the card takes focus.
  useEffect(() => {
    const element = lane.current;

    if (!covering || element === null) return undefined;
    const reveal = () => flushSync(() => hideOutput({ hostKey, workspaceId }, sessionId));

    element.addEventListener(REVEAL_APPROVAL, reveal, { capture: true });

    return () => element.removeEventListener(REVEAL_APPROVAL, reveal, { capture: true });
  }, [covering, hostKey, workspaceId, sessionId]);

  return { lane, panel, view, covering };
};
