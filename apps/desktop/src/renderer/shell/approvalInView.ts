/**
 * Which pending approval ⌘⇧A answers: the card the user is in, else the lowest card on screen,
 * else the only one pending. With several pending and none shown, it answers none.
 */
import { hostApprovalKey } from "../../shared/approvalKey.ts";
import type { ApprovalRequest } from "@polaris/protocol";
import { useCallback } from "react";

const shown = new Map<string, Set<HTMLElement>>();

/** Marks the scroller cards sit in (the conversation), so "on screen" means inside it. */
export const APPROVAL_VIEWPORT = "data-approval-viewport";

/** Asks the conversation around a card to release the end and bring the card's row to the top. */
export const REVEAL_APPROVAL = "polaris:reveal-approval";

/** Marks a part of a write's card that must be fully in view before it runs from elsewhere. */
export const APPROVAL_PART = "data-approval-part";

/** A ref for an approval's card: while mounted, the card can be the one in view. */
export const useShownApproval = (key: string) =>
  useCallback(
    (element: HTMLElement | null) => {
      if (element === null) return undefined;
      const cards = shown.get(key) ?? new Set();

      cards.add(element);
      shown.set(key, cards);

      return () => {
        cards.delete(element);

        if (cards.size === 0) shown.delete(key);
      };
    },
    [key]
  );

/** The window, narrowed to the scroller the element sits in: what the user can see of it. */
const viewportOf = (element: HTMLElement) => {
  const scroller = element.closest(`[${APPROVAL_VIEWPORT}]`)?.getBoundingClientRect();
  const top = Math.max(0, scroller?.top ?? 0);
  const bottom = Math.min(window.innerHeight, scroller?.bottom ?? window.innerHeight);

  return { top, bottom };
};

/** Any of the card inside its viewport: it can be the one ⌘⇧A means. */
export const onScreen = (element: HTMLElement) => {
  const rect = element.getBoundingClientRect();
  const view = viewportOf(element);

  return rect.height > 0 && rect.bottom > view.top && rect.top < view.bottom;
};

// Sub-pixel layout can put a fully shown edge a fraction outside.
const SLACK = 1;

const fullyShown = (part: Element, view: { top: number; bottom: number }) => {
  const rect = part.getBoundingClientRect();

  return rect.height > 0 && rect.top >= view.top - SLACK && rect.bottom <= view.bottom + SLACK;
};

/**
 * A write's card is in view when its statement (SQL through the dry run's kicker) and its Run row
 * are wholly inside the conversation's viewport; a card without parts must be wholly inside.
 */
const partsOf = (card: HTMLElement): ReadonlyArray<Element> => {
  const parts = [...card.querySelectorAll(`[${APPROVAL_PART}]`)];

  return parts.length === 0 ? [card] : parts;
};

export const writeInView = (card: HTMLElement) => {
  const view = viewportOf(card);

  return partsOf(card).every((part) => fullyShown(part, view));
};

/** The window is in front of the user: shown, not minimized or hidden, and the app they're in. */
const windowSeen = () => document.visibilityState === "visible" && document.hasFocus();

// Probes across a part at most this far apart, up to MAX_PROBES a side, so a small cover is hit.
const PROBE_GAP = 16;

const MAX_PROBES = 16;

/** Where a cover would show: a grid across the part, its edges just inside. */
const probes = (rect: DOMRect): ReadonlyArray<readonly [number, number]> => {
  const dx = Math.min(2, rect.width / 2);
  const dy = Math.min(2, rect.height / 2);

  const axis = (from: number, span: number) => {
    const n = Math.min(MAX_PROBES, Math.max(2, Math.ceil(span / PROBE_GAP) + 1));

    return Array.from({ length: n }, (_, i) => from + (span * i) / (n - 1));
  };

  const xs = axis(rect.left + dx, rect.width - 2 * dx);
  const ys = axis(rect.top + dy, rect.height - 2 * dy);

  return xs.flatMap((x) => ys.map((y) => [x, y] as const));
};

/** Layers that float over the page; hit-testing misses one that takes no pointer events. */
const LAYERS = [
  ...["dialog", "popover", "hover-card", "tooltip", "dropdown-menu", "context-menu", "select"].map(
    (slot) => `[data-slot="${slot}-content"]`
  ),
  ...["dialog", "alertdialog", "menu", "listbox", "tooltip"].map((role) => `[role="${role}"]`),
].join(",");

const overlaps = (a: DOMRect, b: DOMRect) =>
  a.width > 0 &&
  a.height > 0 &&
  a.left < b.right &&
  b.left < a.right &&
  a.top < b.bottom &&
  b.top < a.bottom;

/** An open layer over the part that isn't the card's own nor holds the card, by geometry. */
const layerOver = (card: HTMLElement, rect: DOMRect) =>
  [...document.querySelectorAll<HTMLElement>(LAYERS)].some(
    (layer) =>
      !card.contains(layer) &&
      !layer.contains(card) &&
      overlaps(layer.getBoundingClientRect(), rect)
  );

/** Nothing sits over the part: what the page would hit there is the card's own, and no layer is. */
const uncovered = (card: HTMLElement, part: Element) => {
  const rect = part.getBoundingClientRect();

  return (
    !layerOver(card, rect) &&
    probes(rect).every(([x, y]) => {
      const hit = document.elementFromPoint(x, y);

      return hit !== null && card.contains(hit);
    })
  );
};

/**
 * A write's card the user sees: the window shown and focused, its statement and Run row wholly in
 * the conversation's viewport, and no popover, dialog or menu over them.
 */
export const writeSeen = (card: HTMLElement) =>
  windowSeen() && writeInView(card) && partsOf(card).every((part) => uncovered(card, part));

/** Whether a card of the approval is in front of the user now, so what it asks has been seen. */
export const isApprovalOnScreen = (key: string, visible: (e: HTMLElement) => boolean = writeSeen) =>
  [...(shown.get(key) ?? [])].some((element) => visible(element));

/** Brings a mounted card's top into view and focuses it, so ⌘↵ there runs it; false if none. */
export const revealApproval = (key: string) => {
  const cards = [...(shown.get(key) ?? [])];
  const card = cards.find((c) => c.hasAttribute("tabindex")) ?? cards[0];

  if (card === undefined) return false;

  const handled = !card.dispatchEvent(
    new Event(REVEAL_APPROVAL, { bubbles: true, cancelable: true })
  );

  if (!handled) card.scrollIntoView?.({ block: "start" });
  card.focus({ preventScroll: true });

  return true;
};

/**
 * Shows a card that lies under Output's overlay (its conversation is inert there) instead of
 * answering it unseen; false when some card of it isn't covered, or none is mounted.
 */
export const revealIfCovered = (key: string) => {
  const cards = [...(shown.get(key) ?? [])];

  return (
    cards.length > 0 &&
    cards.every((card) => card.closest("[inert]") !== null) &&
    revealApproval(key)
  );
};

export const approvalInView = (
  hostKey: string,
  pending: ReadonlyArray<ApprovalRequest>,
  visible: (element: HTMLElement) => boolean = onScreen
): ApprovalRequest | null => {
  // A Secret Request is answered only in its card, never approved or denied from a shortcut.
  const answerable = pending.filter((r) => r.kind !== "secret");

  const cards = answerable.flatMap((request) =>
    [...(shown.get(hostApprovalKey(hostKey, request)) ?? [])].map((element) => ({
      request,
      element,
    }))
  );

  const focus = document.activeElement;
  const focused = cards.find(({ element }) => focus !== null && element.contains(focus));

  if (focused !== undefined) return focused.request;
  let lowest: { request: ApprovalRequest; top: number } | null = null;

  for (const { request, element } of cards) {
    const top = element.getBoundingClientRect().top;

    if (visible(element) && (lowest === null || top > lowest.top)) lowest = { request, top };
  }

  if (lowest !== null) return lowest.request;

  return answerable.length === 1 ? (answerable[0] ?? null) : null;
};
