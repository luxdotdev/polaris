/**
 * Dragging an item among its siblings, in the top bar (x) and its All list (y). Items carry
 * `data-sort-group` and `data-sort-item`, inside one `data-sort-scroller`; the dragged one follows
 * the pointer, a line shows where it lands, and esc puts it back.
 */
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { dragged, dropIndex, dropLine, type Extent } from "../routes/barMoves.ts";

export type Axis = "x" | "y";

export interface Drag {
  readonly group: string;
  readonly item: string;
  /** Where the insertion line shows, in the scroller's content; null where it started. */
  readonly line: number | null;
}

/** A drop: the group's items as they were on screen, and the dragged one's new index. */
export type OnDrop = (
  group: string,
  item: string,
  visible: ReadonlyArray<string>,
  to: number
) => void;

/** A press that moves less than this is a click. */
const SLOP = 5;

/** This near the scroller's edge a drag scrolls it, this many px a frame. */
const EDGE = 36;

const EDGE_STEP = 9;

const pointer = (axis: Axis, event: { readonly clientX: number; readonly clientY: number }) =>
  axis === "x" ? event.clientX : event.clientY;

const scrollOf = (axis: Axis, scroller: HTMLElement) =>
  axis === "x" ? scroller.scrollLeft : scroller.scrollTop;

const boxOf = (axis: Axis, element: HTMLElement): Extent => {
  const box = element.getBoundingClientRect();

  return axis === "x" ? { start: box.left, end: box.right } : { start: box.top, end: box.bottom };
};

/** One click right after a drop belongs to the drag, not to the item under it. */
const swallowClick = () => {
  const swallow = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  window.addEventListener("click", swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
};

interface Session {
  readonly move: (event: PointerEvent) => void;
  /** Ends the drag; true when it had begun (the press moved past the slop). */
  readonly end: (dropped: boolean) => boolean;
}

interface SessionInput {
  readonly axis: Axis;
  readonly element: HTMLElement;
  readonly scroller: HTMLElement;
  readonly group: string;
  readonly item: string;
  readonly from: number;
  readonly show: (drag: Drag | null) => void;
  readonly drop: OnDrop;
}

const startSession = (input: SessionInput): Session => {
  const { axis, element, scroller, group, item, from, show, drop } = input;

  const items = [...scroller.querySelectorAll<HTMLElement>("[data-sort-item]")].filter(
    (e) => e.dataset["sortGroup"] === group
  );

  const visible = items.map((e) => e.dataset["sortItem"] ?? "");
  const origin = visible.indexOf(item);
  const view = boxOf(axis, scroller);
  const scrolled = scrollOf(axis, scroller);

  // In the scroller's content, so they hold while it scrolls.
  const inContent = (e: HTMLElement): Extent => {
    const box = boxOf(axis, e);
    const by = scrolled - view.start;

    return { start: box.start + by, end: box.end + by };
  };

  const home = inContent(element);
  const others = items.flatMap((e) => (e === element ? [] : [inContent(e)]));
  let at = from;
  let to = origin;
  let frame: number | null = null;
  let begun = false;

  const place = () => {
    const held = dragged(others, home, at - from + scrollOf(axis, scroller) - scrolled);
    const by = held.start - home.start;
    const next = dropIndex(others, home, held);

    element.style.transform = axis === "x" ? `translateX(${by}px)` : `translateY(${by}px)`;

    if (next === to && frame !== null) return;
    to = next;
    show({ group, item, line: to === origin ? null : dropLine(others, to) });
  };

  const tick = () => {
    const step = at < view.start + EDGE ? -EDGE_STEP : at > view.end - EDGE ? EDGE_STEP : 0;

    if (step !== 0) {
      const last = others.at(-1)?.end ?? home.end;
      const limit = Math.max(home.end, last) + 8 - (view.end - view.start);
      const next = Math.min(Math.max(0, scrollOf(axis, scroller) + step), Math.max(0, limit));

      // Never scrolls past the group's own items: the dragged one can't land there.
      if (step < 0 || next > scrollOf(axis, scroller))
        scroller.scrollTo(axis === "x" ? { left: next } : { top: next });
      place();
    }

    frame = requestAnimationFrame(tick);
  };

  return {
    move: (event) => {
      at = pointer(axis, event);

      if (!begun && Math.abs(at - from) < SLOP) return;
      begun = true;
      element.dataset["dragging"] = "";
      place();
      frame ??= requestAnimationFrame(tick);
    },
    end: (dropped) => {
      if (frame !== null) cancelAnimationFrame(frame);
      element.style.transform = "";
      delete element.dataset["dragging"];

      if (!begun) return false;
      show(null);

      if (dropped && to !== origin) drop(group, item, visible, to);

      return true;
    },
  };
};

export interface Reorder {
  readonly drag: Drag | null;
  /** For an item's (or its handle's) `onPointerDown`. */
  readonly press: (event: ReactPointerEvent<HTMLElement>) => void;
}

export const useReorder = (axis: Axis, onDrop: OnDrop): Reorder => {
  const [drag, show] = useState<Drag | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const drop = useRef(onDrop);

  useEffect(() => {
    drop.current = onDrop;
  });
  useEffect(() => () => stop.current?.(), []);

  const press = (event: ReactPointerEvent<HTMLElement>) => {
    const element = event.currentTarget.closest<HTMLElement>("[data-sort-item]");
    const scroller = event.currentTarget.closest<HTMLElement>("[data-sort-scroller]");
    const { sortGroup: group, sortItem: item } = element?.dataset ?? {};

    // Control-click is macOS's right-click.
    if (event.button !== 0 || event.ctrlKey || element === null || scroller === null) return;

    if (group === undefined || item === undefined) return;
    // A chip inside a Host's own item: only the innermost takes the press.
    event.stopPropagation();
    stop.current?.();

    const session = startSession({
      axis,
      element,
      scroller,
      group,
      item,
      from: pointer(axis, event),
      show,
      drop: (...args) => drop.current(...args),
    });

    const controller = new AbortController();
    const { signal } = controller;

    const finish = (dropped: boolean, held = false) => {
      controller.abort();
      stop.current = null;

      if (!session.end(dropped)) return;

      // Cancelled with the button still down: the click comes at its release.
      if (held) window.addEventListener("pointerup", swallowClick, { once: true });
      else swallowClick();
    };

    stop.current = () => finish(false);
    window.addEventListener("pointermove", session.move, { signal });
    window.addEventListener("pointerup", () => finish(true), { signal });
    window.addEventListener("pointercancel", () => finish(false), { signal });
    window.addEventListener("blur", () => finish(false), { signal });
    window.addEventListener(
      "keydown",
      (key) => {
        if (key.key !== "Escape") return;
        // The All list stays open: esc is the drag's.
        key.preventDefault();
        key.stopPropagation();
        finish(false, true);
      },
      { capture: true, signal }
    );
  };

  return { drag, press };
};
