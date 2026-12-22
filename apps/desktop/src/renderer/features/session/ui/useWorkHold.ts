/**
 * Keeps a Turn's work from collapsing under the user (DESIGN.md, Turns in the conversation):
 * while a Turn runs it is held whenever the user has scrolled up from the end, or once they
 * open something in it. Whatever is held as the Turn finishes stays open until the session's
 * view closes or the user collapses it.
 */
import { type RefObject, useEffect, useRef, useState } from "react";
import type { TurnView } from "../../../store/sessionModel.ts";
import { useSettings } from "../../settings/store.ts";
import { holdWork, releaseWork, type SessionUi } from "../state.ts";

/** The Turns whose work stays open, or null while "Collapse finished work" is off. */
export const useHeldWork = (ui: SessionUi): ReadonlySet<string> | null =>
  useSettings((s) => s.sessions.collapseFinishedWork) ? ui.heldWork : null;

/** Returns what to tell when the list starts or stops following its end. */
export const useWorkHold = (
  uiKey: string,
  turns: ReadonlyArray<TurnView>,
  host: RefObject<HTMLElement | null>
): ((pinned: boolean) => void) => {
  const [pinned, setPinned] = useState(true);
  const opened = useRef(new Set<string>());
  const last = turns.at(-1)?.turn;
  const running = last?.status === "working" ? last.id : null;

  useEffect(() => () => releaseWork(uiKey), [uiKey]);

  useEffect(() => {
    if (running !== null) holdWork(uiKey, running, !pinned || opened.current.has(running));
  }, [uiKey, running, pinned]);

  useEffect(() => {
    const element = host.current;

    if (element === null || running === null) return;

    // Before the click toggles it: a disclosure still closed is one being opened.
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const row = target?.closest(`[data-row-key^="${CSS.escape(running)}:"]`);

      if (row == null || target?.closest('[aria-expanded="false"]') == null) return;
      opened.current.add(running);
      holdWork(uiKey, running, true);
    };

    element.addEventListener("click", onClick, true);

    return () => element.removeEventListener("click", onClick, true);
  }, [uiKey, running, host]);

  return setPinned;
};
