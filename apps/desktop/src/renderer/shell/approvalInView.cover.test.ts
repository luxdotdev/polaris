/** V-388: a write's card counts as seen only when nothing lies over its statement or Run row. */
import "../test/dom.testing.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { APPROVAL_PART, APPROVAL_VIEWPORT, writeSeen } from "./approvalInView.ts";

const OWN = ["visibilityState", "hasFocus", "elementFromPoint"] as const;

const saved = new Map(OWN.map((name) => [name, Object.getOwnPropertyDescriptor(document, name)]));

const box = (left: number, top: number, width: number, height: number) => () =>
  new DOMRect(left, top, width, height);

/** A hover card's area over the statement: x 40–120, y 140–170, between the old five probes. */
const inCover = (x: number, y: number) => x >= 40 && x <= 120 && y >= 140 && y <= 170;

let card: HTMLElement;

let cover: HTMLElement;

let coverAt: (x: number, y: number) => boolean;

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

  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true });
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: (x: number, y: number) =>
      coverAt(x, y) ? cover : card.querySelector(`[${APPROVAL_PART}="statement"]`),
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

test.each(["tooltip", "popover"])(
  "a %s layer over the statement that takes no pointer events hides it",
  (slot) => {
    cover.dataset["slot"] = `${slot}-content`;
    cover.getBoundingClientRect = box(40, 140, 80, 30);

    expect(writeSeen(card)).toBe(false);
  }
);

test("a layer elsewhere on the page, or the dialog the card sits in, doesn't", () => {
  cover.setAttribute("role", "dialog");
  cover.getBoundingClientRect = box(0, 400, 600, 100);
  const host = document.createElement("div");

  host.setAttribute("role", "dialog");
  host.getBoundingClientRect = box(0, 0, 600, 600);
  document.body.append(host);
  host.append(card.parentElement ?? card);

  expect(writeSeen(card)).toBe(true);
});
