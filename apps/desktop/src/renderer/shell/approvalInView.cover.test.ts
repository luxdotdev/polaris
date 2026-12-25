/** V-388: a write's card counts as seen only when nothing lies over its statement or Run row. */
import "../test/dom.testing.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { APPROVAL_PART, APPROVAL_VIEWPORT, writeSeen } from "./approvalInView.ts";

const OWN = ["visibilityState", "hasFocus", "elementFromPoint", "elementsFromPoint"] as const;

const saved = new Map(OWN.map((name) => [name, Object.getOwnPropertyDescriptor(document, name)]));

const box = (left: number, top: number, width: number, height: number) => () =>
  new DOMRect(left, top, width, height);

/** A hover card's area over the statement: x 40–120, y 140–170, between the old five probes. */
const inCover = (x: number, y: number) => x >= 40 && x <= 120 && y >= 140 && y <= 170;

let card: HTMLElement;

let cover: HTMLElement;

let coverAt: (x: number, y: number) => boolean;

/** The page paints the cover under the card, as a sibling behind it is. */
let behind: boolean;

const within = (element: Element, x: number, y: number) => {
  const r = element.getBoundingClientRect();

  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
};

/** As Chromium hit-tests: not an inert element, nor one an important rule takes events from. */
const hittable = () =>
  cover.closest("[inert]") === null && cover.style.getPropertyPriority("pointer-events") === "";

beforeEach(() => {
  const viewport = document.createElement("div");

  viewport.setAttribute(APPROVAL_VIEWPORT, "");
  viewport.getBoundingClientRect = box(0, 0, 600, 600);
  card = document.createElement("section");
  card.getBoundingClientRect = box(0, 80, 600, 300);

  for (const [name, rect] of [
    ["statement", box(0, 100, 600, 200)],
    ["run", box(0, 320, 600, 40)],
  ] as const) {
    const part = document.createElement("div");

    part.setAttribute(APPROVAL_PART, name);
    part.getBoundingClientRect = rect;
    card.append(part);
  }

  viewport.append(card);
  cover = document.createElement("div");
  document.body.append(viewport, cover);
  coverAt = () => false;
  behind = false;

  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true });
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: (x: number, y: number) =>
      coverAt(x, y) ? cover : card.querySelector(`[${APPROVAL_PART}="statement"]`),
  });
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: (x: number, y: number) => {
      const over = coverAt(x, y) || (hittable() && within(cover, x, y)) ? [cover] : [];

      return behind ? [card, ...over] : [...over, card];
    },
  });
});

afterEach(() => {
  document.body.replaceChildren();

  for (const [name, descriptor] of saved)
    if (descriptor === undefined) Reflect.deleteProperty(document, name);
    else Object.defineProperty(document, name, descriptor);
});

test("uncovered, the card is seen", () => {
  expect(writeSeen(card)).toBe(true);
});

test("a cover over the statement between its centre and corners hides it", () => {
  coverAt = inCover;

  expect(writeSeen(card)).toBe(false);
});

// 6 by 6 px between two probes, with no pointer events and no known slot or role.
const small = () => {
  cover.style.pointerEvents = "none";
  cover.getBoundingClientRect = box(45, 145, 6, 6);
};

test("anything drawn over the statement hides it, however small and whatever it is", () => {
  small();
  cover.style.backgroundColor = "rgb(20, 20, 20)";

  expect(writeSeen(card)).toBe(false);
});

test.each([
  ["is inert", () => cover.setAttribute("inert", "")],
  [
    "sits in an inert part",
    () => {
      const leaving = document.createElement("div");

      leaving.setAttribute("inert", "");
      cover.replaceWith(leaving);
      leaving.append(cover);
    },
  ],
  [
    "has pointer events off, important",
    () => cover.style.setProperty("pointer-events", "none", "important"),
  ],
] as const)("a cover that %s hides the statement (V-533)", (_case, dress) => {
  cover.getBoundingClientRect = box(45, 145, 6, 6);
  cover.style.backgroundColor = "rgb(20, 20, 20)";
  dress();

  expect(writeSeen(card)).toBe(false);
});

test.each([
  ["empty, so it could hold a closed shadow root", (): void => undefined],
  ["a custom element", () => cover.replaceWith((cover = document.createElement("x-cover")))],
  [
    "bordered on one side only",
    () => {
      cover.append(document.createElement("br"));
      cover.style.borderLeft = "6px solid rgb(20, 20, 20)";
    },
  ],
] as const)("a cover that is %s hides the statement (V-388)", (_case, dress) => {
  dress();
  small();

  expect(writeSeen(card)).toBe(false);
});

test("text drawn over the Run row hides it", () => {
  cover.getBoundingClientRect = box(10, 330, 40, 12);
  cover.textContent = "Saved";

  expect(writeSeen(card)).toBe(false);
});

// The card's round corner shows what is behind it: the probes there used to refuse every card.
test("what lies over the Run row's padding alone doesn't hide it", () => {
  const run = card.querySelector<HTMLElement>(`[${APPROVAL_PART}="run"]`);

  if (run === null) throw new Error("no Run row");
  run.style.padding = "12px 18px";
  coverAt = (x, y) => x < 10 && y > 350;

  expect(writeSeen(card)).toBe(true);
});

test.each([
  ["is empty and one the app is known to ship", () => cover.setAttribute("role", "separator")],
  ["holds only what draws nothing", () => cover.append(document.createElement("div"))],
  [
    "is invisible",
    () => {
      cover.style.backgroundColor = "rgb(20, 20, 20)";
      cover.style.visibility = "hidden";
    },
  ],
  [
    "is painted behind the card",
    () => {
      cover.style.backgroundColor = "rgb(20, 20, 20)";
      behind = true;
    },
  ],
] as const)("an element over the statement that %s doesn't hide it", (_case, dress) => {
  small();
  dress();

  expect(writeSeen(card)).toBe(true);
});

test("a layer elsewhere on the page, or the dialog the card sits in, doesn't", () => {
  cover.setAttribute("role", "dialog");
  cover.style.backgroundColor = "rgb(20, 20, 20)";
  cover.getBoundingClientRect = box(0, 400, 600, 100);
  const host = document.createElement("div");

  host.setAttribute("role", "dialog");
  host.style.backgroundColor = "rgb(20, 20, 20)";
  host.getBoundingClientRect = box(0, 0, 600, 600);
  document.body.append(host);
  host.append(card.parentElement ?? card);

  expect(writeSeen(card)).toBe(true);
});
