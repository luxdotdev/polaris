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

const overlapOf = (a: DOMRect, b: DOMRect) => {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const width = Math.min(a.right, b.right) - left;
  const height = Math.min(a.bottom, b.bottom) - top;

  return width > 0 && height > 0 ? new DOMRect(left, top, width, height) : null;
};

const REPLACED = "img,svg,canvas,video,iframe,input,textarea,select,webview";

const CLEAR = /^(transparent|rgba\(.*,\s*0\)|.*\/\s*0%?\s*\))$/;

/** Whether the element itself draws something: a transparent wrapper hides nothing. */
const paints = (element: Element) => {
  const style = getComputedStyle(element);

  return (
    !CLEAR.test(style.backgroundColor || "transparent") ||
    (style.backgroundImage || "none") !== "none" ||
    (style.boxShadow || "none") !== "none" ||
    (style.backdropFilter || "none") !== "none" ||
    Number.parseFloat(style.borderTopWidth || "0") > 0 ||
    element.matches(REPLACED) ||
    [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim() !== ""
    )
  );
};

/** Every element takes hits while `read` runs, so a cover with no pointer events is found too. */
const withEveryHit = <A>(read: () => A): A => {
  const sheet = new CSSStyleSheet();

  sheet.replaceSync("* { pointer-events: auto !important; }");
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];

  try {
    return read();
  } finally {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
  }
};

/**
 * No hit test finds it, whatever `withEveryHit` says: it is inert, or an important rule keeps its
 * pointer events off (a dialog's scrim fading out).
 */
const unhittable = (element: Element) =>
  element.closest("[inert]") !== null || getComputedStyle(element).pointerEvents === "none";

/**
 * The element is painted above the card at some point of `rect`: hit before anything of the card's.
 * One that can't be hit has no known place in the stack, so it counts as above (V-533).
 */
const above = (card: HTMLElement, element: Element, rect: DOMRect) => {
  const points = [
    [rect.left + rect.width / 2, rect.top + rect.height / 2] as const,
    ...probes(rect),
  ];

  let found = false;

  const over = points.some(([x, y]) => {
    const stack = document.elementsFromPoint(x, y);
    const at = stack.indexOf(element);

    found ||= at !== -1;

    return at !== -1 && !stack.slice(0, at).some((hit) => card.contains(hit));
  });

  return over || (!found && unhittable(element));
};

/**
 * What is drawn over the part, however small and whatever it is: every visible element that
 * isn't the card's own nor holds it, hit-tested where it overlaps (V-388).
 */
const drawnOver = (card: HTMLElement, rect: DOMRect) => {
  const near = [...document.body.querySelectorAll("*")].flatMap((element) => {
    if (card.contains(element) || element.contains(card)) return [];
    const over = overlapOf(element.getBoundingClientRect(), rect);

    return over === null ? [] : [{ element, over }];
  });

  const drawn = near.filter(
    ({ element }) =>
      element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      paints(element)
  );

  return (
    drawn.length > 0 &&
    withEveryHit(() => drawn.some(({ element, over }) => above(card, element, over)))
  );
};

const px = (value: string) => Number.parseFloat(value) || 0;

/** What the part shows, inside its padding, which the card's round corners and the button to the end overlap. */
const contentRect = (part: Element) => {
  const rect = part.getBoundingClientRect();
  const style = getComputedStyle(part);
  const left = px(style.borderLeftWidth) + px(style.paddingLeft);
  const top = px(style.borderTopWidth) + px(style.paddingTop);
  const right = px(style.borderRightWidth) + px(style.paddingRight);
  const bottom = px(style.borderBottomWidth) + px(style.paddingBottom);

  return new DOMRect(
    rect.left + left,
    rect.top + top,
    rect.width - left - right,
    rect.height - top - bottom
  );
};

/** Nothing sits over the part: what the page hits there is the card's own, and nothing is drawn on it. */
const uncovered = (card: HTMLElement, part: Element) => {
  const rect = contentRect(part);

  return (
    probes(rect).every(([x, y]) => {
      const hit = document.elementFromPoint(x, y);

      return hit !== null && card.contains(hit);
    }) && !drawnOver(card, rect)
  );
};

/**
 * A write's card the user sees: the window shown and focused, its statement and Run row wholly in
 * the conversation's viewport, and nothing drawn over them.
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
