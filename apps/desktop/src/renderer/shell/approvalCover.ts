/**
 * What is painted over a part of an approval's card. An element stacked above the card is a cover
 * unless it is shown to draw nothing there: every way an element paints is read here, and one that
 * can't be read (a custom element, a shadow root) counts as painting (V-388).
 */

const CLEAR = /^(transparent|rgba\(.*,\s*0\)|.*\/\s*0%?\s*\))$/;

/** Tags that draw only their styles, their text and their children; any other may draw by itself. */
const PLAIN = new Set(
  (
    "html body div span p a button section main header footer nav aside article address hgroup " +
    "search h1 h2 h3 h4 h5 h6 ul ol li menu dl dt dd pre code kbd samp var strong em b i u s small " +
    "sub sup mark time data cite dfn abbr bdi bdo del ins q label output form fieldset legend " +
    "figure figcaption blockquote table caption colgroup col thead tbody tfoot tr td th br wbr " +
    "details summary dialog picture ruby rb rt rp"
  ).split(" ")
);

/** Tags that can hold a shadow root, whose drawing a closed one hides from us. */
const HOSTS = /^(article|aside|blockquote|body|div|footer|h[1-6]|header|main|nav|p|section|span)$/;

/** Polaris's own empty elements that can lie over a conversation: the composer's menu slot, resize handles, screen-reader text. */
const KNOWN_EMPTY = '[data-side="above"], [role="separator"], .sr-only';

const px = (value: string) => Number.parseFloat(value) || 0;

const clear = (colour: string) => CLEAR.test(colour || "transparent");

const set = (value: string) => value !== "" && value !== "none" && value !== "normal";

const overlapOf = (a: DOMRect, b: DOMRect) => {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const width = Math.min(a.right, b.right) - left;
  const height = Math.min(a.bottom, b.bottom) - top;

  return width > 0 && height > 0 ? new DOMRect(left, top, width, height) : null;
};

const edges = (left: number, top: number, right: number, bottom: number) =>
  new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));

const grow = (r: DOMRect, x: number, y = x) =>
  edges(r.left - x, r.top - y, r.right + x, r.bottom + y);

/** What of `outer` lies outside `inner`: a border, an outline or a shadow leaves the middle clear. */
const frame = (outer: DOMRect, inner: DOMRect): ReadonlyArray<DOMRect> => [
  edges(outer.left, outer.top, outer.right, Math.min(outer.bottom, inner.top)),
  edges(outer.left, Math.max(outer.top, inner.bottom), outer.right, outer.bottom),
  edges(outer.left, outer.top, Math.min(outer.right, inner.left), outer.bottom),
  edges(Math.max(outer.left, inner.right), outer.top, outer.right, outer.bottom),
];

const SIDES = ["Top", "Right", "Bottom", "Left"] as const;

const bordersOf = (style: CSSStyleDeclaration, box: DOMRect) => {
  const image = set(style.borderImageSource);

  const [top = 0, right = 0, bottom = 0, left = 0] = SIDES.map((side) =>
    image || !clear(style[`border${side}Color`]) ? px(style[`border${side}Width`]) : 0
  );

  return frame(box, edges(box.left + left, box.top + top, box.right - right, box.bottom - bottom));
};

const outlineOf = (style: CSSStyleDeclaration, box: DOMRect) => {
  if (!set(style.outlineStyle) || clear(style.outlineColor)) return [];
  const inner = grow(box, px(style.outlineOffset));

  return frame(grow(inner, px(style.outlineWidth)), inner);
};

/** Each shadow as far as it is solid: where its blur fades it, what is under it still reads. */
const shadowsOf = (style: CSSStyleDeclaration, box: DOMRect) =>
  (set(style.boxShadow) ? style.boxShadow : "")
    .split(/,(?![^(]*\))/)
    .flatMap((shadow): ReadonlyArray<DOMRect> => {
      const [x = 0, y = 0, blur = 0, spread = 0] = [...shadow.matchAll(/(-?[\d.]+)px/g)].map((m) =>
        Number(m[1])
      );

      if (shadow.trim() === "" || clear(shadow.replace(/\s-?[\d.]+px.*$/, "").trim())) return [];

      if (shadow.includes("inset")) return [box];
      const cast = grow(box, spread - blur);

      return frame(edges(cast.left + x, cast.top + y, cast.right + x, cast.bottom + y), box);
    });

const invisible = (style: CSSStyleDeclaration) => /hidden|collapse/.test(style.visibility);

const filled = (style: CSSStyleDeclaration) =>
  !clear(style.backgroundColor) ||
  set(style.backgroundImage) ||
  set(style.backdropFilter) ||
  (style.display === "list-item" && (set(style.listStyleType) || set(style.listStyleImage)));

/** What the styles of a box draw, for an element or a pseudo-element. */
const styled = (style: CSSStyleDeclaration, box: DOMRect): ReadonlyArray<DOMRect> => [
  ...(filled(style) ? [box] : []),
  ...bordersOf(style, box),
];

const textOf = (element: Element) => {
  const range = document.createRange();

  return [...element.childNodes].flatMap((node) => {
    if (node.nodeType !== Node.TEXT_NODE || node.textContent?.trim() === "") return [];
    range.selectNodeContents(node);

    return [range.getBoundingClientRect()];
  });
};

/**
 * The element may draw what the page can't read: it isn't plain HTML, has a shadow root, holds
 * children the page doesn't lay out (as a shadow host does), or is empty and could be a host.
 */
const unreadable = (element: Element) => {
  if (!PLAIN.has(element.localName) || element.shadowRoot !== null) return true;

  if (!HOSTS.test(element.localName) || element.matches(KNOWN_EMPTY)) return false;
  const [child] = element.children;

  if (child !== undefined) return getComputedStyle(child).display === "";

  return textOf(element).every((r) => r.width === 0 || r.height === 0);
};

const scrollbars = (element: Element, style: CSSStyleDeclaration) =>
  element instanceof HTMLElement &&
  /auto|scroll/.test(`${style.overflowX} ${style.overflowY}`) &&
  (element.offsetWidth - element.clientWidth >
    px(style.borderLeftWidth) + px(style.borderRightWidth) + 1 ||
    element.offsetHeight - element.clientHeight >
      px(style.borderTopWidth) + px(style.borderBottomWidth) + 1);

const moved = (style: CSSStyleDeclaration) =>
  [style.transform, style.translate, style.scale, style.rotate].some(set);

const holdsFixed = (style: CSSStyleDeclaration) =>
  moved(style) ||
  [style.filter, style.backdropFilter, style.perspective].some(set) ||
  /paint|layout|strict|content/.test(style.contain) ||
  /transform|translate|scale|rotate|filter|perspective/.test(style.willChange) ||
  /size/.test(style.containerType);

/** The box a positioned pseudo-element's `left` and `top` count from, scrolled with its content. */
const containerOf = (element: Element, position: string): DOMRect => {
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    const style = getComputedStyle(at);

    if (holdsFixed(style) || (position === "absolute" && style.position !== "static")) {
      const r = at.getBoundingClientRect();

      return edges(
        r.left + px(style.borderLeftWidth) - at.scrollLeft,
        r.top + px(style.borderTopWidth) - at.scrollTop,
        r.right,
        r.bottom
      );
    }
  }

  return edges(0, 0, window.innerWidth, window.innerHeight);
};

/** What is left of a box the element draws once its scrollers cut it, `own` its own scroller too. */
const clipped = (element: Element, ink: DOMRect, own: boolean): DOMRect | null => {
  let left: DOMRect | null = ink;
  let out = "";

  for (let at: Element | null = element; at !== null && left !== null; at = at.parentElement) {
    const style = getComputedStyle(at);

    // A positioned box escapes the scrollers below the box that holds it.
    if (out !== "" && (holdsFixed(style) || (out === "absolute" && style.position !== "static")))
      out = "";
    const cuts = style.overflowX !== "visible" || style.overflowY !== "visible";

    // The page's own overflow is the window's.
    if (cuts && out === "" && (own || at !== element) && at.parentElement?.parentElement != null)
      left = overlapOf(left, at.getBoundingClientRect());

    if (/absolute|fixed/.test(style.position) && out !== "fixed") out = style.position;
  }

  return left;
};

/** How far its own transform can carry a box of this size. */
const reachOf = (style: CSSStyleDeclaration, width: number, height: number) => {
  if (!moved(style)) return 0;
  const m = new DOMMatrix(set(style.transform) ? style.transform : "none");
  const scale = Math.max(1, ...(style.scale.match(/[\d.]+/g) ?? []).map(Number));

  const shift = (set(style.translate) ? style.translate : "")
    .split(" ")
    .reduce(
      (sum, v) => sum + Math.abs(v.endsWith("%") ? (px(v) / 100) * Math.max(width, height) : px(v)),
      0
    );

  const grown = Math.max(1, Math.hypot(m.a, m.b), Math.hypot(m.c, m.d)) * scale;

  return Math.hypot(width, height) * grown + Math.hypot(m.e, m.f) * scale + shift;
};

/** Where a pseudo-element can lie: exact when positioned, else around the element that holds it. */
const pseudoBox = (element: Element, style: CSSStyleDeclaration) => {
  const border = style.boxSizing === "border-box";

  const width =
    px(style.width) +
    (border ? 0 : px(style.paddingLeft) + px(style.paddingRight)) +
    (border ? 0 : px(style.borderLeftWidth) + px(style.borderRightWidth));

  const height =
    px(style.height) +
    (border ? 0 : px(style.paddingTop) + px(style.paddingBottom)) +
    (border ? 0 : px(style.borderTopWidth) + px(style.borderBottomWidth));

  const x = px(style.left) + px(style.marginLeft);
  const y = px(style.top) + px(style.marginTop);
  const reach = reachOf(style, width, height);

  if (style.position === "absolute" || style.position === "fixed") {
    const from = containerOf(element, style.position);

    return grow(
      edges(from.left + x, from.top + y, from.left + x + width, from.top + y + height),
      reach
    );
  }

  return grow(
    element.getBoundingClientRect(),
    width + Math.abs(x) + reach,
    height + Math.abs(y) + reach
  );
};

const PSEUDOS = ["::before", "::after"] as const;

const pseudosOf = (element: Element): ReadonlyArray<DOMRect> =>
  PSEUDOS.flatMap((name) => {
    const style = getComputedStyle(element, name);

    if (!set(style.content) || invisible(style) || style.opacity === "0") return [];
    const box = pseudoBox(element, style);

    return [
      ...(style.content === '""' ? [] : [box]),
      ...styled(style, box),
      ...outlineOf(style, box),
      ...shadowsOf(style, box),
    ];
  });

interface Ink {
  /** Drawn where a hit test finds the element, so its place in the stack is known. */
  readonly inside: ReadonlyArray<DOMRect>;
  /** Drawn past its box or by a pseudo-element, which a hit test there can miss. */
  readonly outside: ReadonlyArray<DOMRect>;
}

/** Hidden with everything in it: not laid out, or wholly transparent. */
const hidden = (element: Element) => {
  let at: Element | null = element;

  // An element with no box of its own still shows its text and pseudo-elements.
  while (at !== null && getComputedStyle(at).display === "contents") at = at.parentElement;

  return at === null || !at.checkVisibility({ opacityProperty: true });
};

/** What the element draws inside `rects`. */
const inkOver = (element: Element, holdsCard: boolean, rects: ReadonlyArray<DOMRect>): Ink => {
  const over = (inks: ReadonlyArray<DOMRect>) =>
    inks.flatMap((ink) => rects.flatMap((rect) => overlapOf(ink, rect) ?? []));

  const past = (inks: ReadonlyArray<DOMRect>, own: boolean) =>
    over(inks).flatMap((ink) => clipped(element, ink, own) ?? []);

  const style = getComputedStyle(element);
  const pseudos = over(pseudosOf(element));

  // Its own box may be invisible while a pseudo-element of it shows.
  if (invisible(style)) return { inside: [], outside: pseudos };
  const box = element.getBoundingClientRect();
  const text = textOf(element);
  const outline = past(outlineOf(style, box), false);

  // What holds the card draws its own box behind it.
  if (holdsCard) return { inside: [], outside: [...pseudos, ...outline, ...past(text, true)] };

  const outside = [
    ...pseudos,
    ...outline,
    ...past(shadowsOf(style, box), false),
    ...past(
      text.flatMap((r) => frame(r, box)),
      true
    ),
  ];

  if (over([box]).length === 0) return { inside: [], outside };

  return {
    inside: over([
      ...styled(style, box),
      ...text.flatMap((r) => overlapOf(r, box) ?? []),
      ...(unreadable(element) || scrollbars(element, style) ? [box] : []),
    ]),
    outside,
  };
};

/** Every element takes hits while `read` runs, so a cover with no pointer events is found too. */
const withEveryHit = <A>(read: () => A): A => {
  const sheet = new CSSStyleSheet();

  sheet.replaceSync("*, *::before, *::after { pointer-events: auto !important; }");
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];

  try {
    return read();
  } finally {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
  }
};

// Probes across a part at most this far apart, up to MAX_PROBES a side.
const PROBE_GAP = 16;

const MAX_PROBES = 16;

type Point = readonly [number, number];

/** A grid across the part, its edges just inside. */
const probes = (rect: DOMRect): ReadonlyArray<Point> => {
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

/**
 * No hit test finds it, whatever `withEveryHit` says: it is inert, or an important rule keeps its
 * pointer events off (a dialog's scrim fading out).
 */
const unhittable = (element: Element) =>
  element.closest("[inert]") !== null || getComputedStyle(element).pointerEvents === "none";

/**
 * Whether the element is painted above the card at some point of `rect`: hit before anything of
 * the card's. Null when no hit finds it there, so its place in the stack isn't known (V-533).
 */
const above = (card: HTMLElement, element: Element, rect: DOMRect): boolean | null => {
  const centre = [rect.left + rect.width / 2, rect.top + rect.height / 2] as const;

  let found = false;

  const over = [centre, ...probes(rect)].some(([x, y]) => {
    const stack = document.elementsFromPoint(x, y);
    const at = stack.indexOf(element);

    found ||= at !== -1;

    return at !== -1 && !stack.slice(0, at).some((hit) => card.contains(hit));
  });

  return found ? over : null;
};

/** Everything on the page, bar the card itself, that draws inside `rects`: over the card or under. */
const drawnAt = (card: HTMLElement, rects: ReadonlyArray<DOMRect>) =>
  [...document.querySelectorAll("*")].flatMap((element) => {
    if (card.contains(element)) return [];
    const holdsCard = element.contains(card);
    const { inside, outside } = inkOver(element, holdsCard, rects);

    return inside.length + outside.length === 0 || hidden(element)
      ? []
      : [{ element, holdsCard, inside, outside }];
  });

type Drawn = ReturnType<typeof drawnAt>[number];

/** What isn't found by a hit counts as over the card, unless a hit test would have found it. */
const covers = (card: HTMLElement, { element, holdsCard, inside, outside }: Drawn) =>
  (holdsCard && outside.length > 0) ||
  inside.some((rect) => above(card, element, rect) ?? unhittable(element)) ||
  outside.some((rect) => above(card, element, rect) ?? true);

/** Hit where neither its box, its text nor a pseudo-element lies: a shadow root of it draws there. */
const drawsElsewhere = (element: Element, [x, y]: Point) =>
  ![element.getBoundingClientRect(), ...textOf(element)].some(
    (r) => x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1
  ) && !PSEUDOS.some((name) => set(getComputedStyle(element, name).content));

/** At every probe the card is there, and only what draws within its own box lies above it. */
const reached = (card: HTMLElement, rects: ReadonlyArray<DOMRect>) =>
  rects.flatMap(probes).every((point) => {
    const hit = document.elementFromPoint(...point);

    if (hit !== null && card.contains(hit)) return true;
    const stack = document.elementsFromPoint(...point);
    const at = stack.findIndex((e) => card.contains(e));

    return at !== -1 && !stack.slice(0, at).some((e) => drawsElsewhere(e, point));
  });

/** Nothing is painted over the parts of the card inside `rects`. */
export const uncovered = (card: HTMLElement, rects: ReadonlyArray<DOMRect>) => {
  const drawn = drawnAt(card, rects);

  // One pass with every hit on: each switch restyles the whole page.
  return withEveryHit(() => reached(card, rects) && !drawn.some((d) => covers(card, d)));
};
