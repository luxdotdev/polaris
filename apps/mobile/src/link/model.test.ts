import { describe, expect, test } from "bun:test";
import { footLayout } from "../horizon/scene.ts";
import {
  fittedSheetHeight,
  HEADING_TOP,
  HEADING_TOP_MIN,
  headingTop,
  scanSheetHeight,
  advance,
  type LinkEvent,
  type LinkStep,
  NOT_A_LINK,
  skyShows,
  starLight,
  startsLink,
} from "./model.ts";

const FOUND = { hostName: "vega-studio", hosts: ["vega-studio", "attic-rpi"] };

const scan: LinkStep = { kind: "scan" };

const paste: LinkStep = { kind: "paste" };

const linking: LinkStep = { kind: "linking", ...FOUND };

const linked: LinkStep = { kind: "linked", ...FOUND };

const failed: LinkStep = { kind: "failed", message: "This link has expired." };

const showScan: LinkEvent = { kind: "show", view: "scan" };

const showPaste: LinkEvent = { kind: "show", view: "paste" };

const readLink: LinkEvent = { kind: "read", found: FOUND };

const readStray: LinkEvent = { kind: "read", found: null };

const relayLinked: LinkEvent = { kind: "linked", hosts: ["vega-studio", "attic-rpi"] };

const refused: LinkEvent = { kind: "refused", message: "the link expired (link-expired)" };

describe("advance", () => {
  test.each<[string, LinkStep, LinkEvent, LinkStep]>([
    ["paste a link instead", scan, showPaste, paste],
    ["the Scan segment", paste, showScan, scan],
    ["a scanned link starts linking", scan, readLink, linking],
    ["a pasted link starts linking", paste, readLink, linking],
    ["a stray QR code is ignored while scanning", scan, readStray, scan],
    [
      "pasted text that isn't a link is refused",
      paste,
      readStray,
      { kind: "failed", message: NOT_A_LINK },
    ],
    ["the relay links", linking, relayLinked, linked],
    [
      "the relay refuses with its message",
      linking,
      refused,
      { kind: "failed", message: refused.message },
    ],
    ["scan again", failed, showScan, scan],
    ["paste a link instead after a failure", failed, showPaste, paste],
    ["a new link after a failure", failed, readLink, linking],
    ["the scanner firing again mid-link is ignored", linking, readLink, linking],
    ["switching views mid-link is ignored", linking, showPaste, linking],
    ["nothing moves a linked sheet back", linked, showScan, linked],
    ["a linked sheet reads nothing more", linked, readLink, linked],
    ["a late refusal can't undo a link", linked, refused, linked],
    ["an outcome with no link under way is dropped", scan, relayLinked, scan],
    ["a refusal with no link under way is dropped", paste, refused, paste],
  ])("%s", (_name, step, event, next) => {
    expect(advance(step, event)).toEqual(next);
  });

  test("the linked step names the hosts the relay linked, not only those the link named", () => {
    expect(advance(linking, { kind: "linked", hosts: ["vega-studio"] })).toEqual({
      kind: "linked",
      hostName: "vega-studio",
      hosts: ["vega-studio"],
    });
  });
});

describe("startsLink", () => {
  test("only entering linking uses the link", () => {
    expect(startsLink(scan, advance(scan, readLink))).toBe(true);
    expect(startsLink(failed, advance(failed, readLink))).toBe(true);
    expect(startsLink(linking, advance(linking, readLink))).toBe(false);
    expect(startsLink(paste, advance(paste, readStray))).toBe(false);
  });
});

describe("starLight", () => {
  test.each<[LinkStep, ReturnType<typeof starLight>]>([
    [scan, "rest"],
    [paste, "rest"],
    [linking, "twinkle"],
    [linked, "bright"],
    [failed, "dim"],
  ])("%o lights the star %s", (step, light) => {
    expect(starLight(step)).toBe(light);
  });
});

describe("fittedSheetHeight", () => {
  test("keeps each step's artboard height until its body outgrows it", () => {
    expect(fittedSheetHeight({ kind: "scan" }, false, 0, 34)).toBe(
      scanSheetHeight({ kind: "scan" }, false)
    );
    expect(fittedSheetHeight(failed, false, 120, 34)).toBe(scanSheetHeight(failed, false));
  });

  test("grows past the artboard by what the body needs, so the last button isn't cut off", () => {
    const tall = fittedSheetHeight(failed, false, 300, 34);

    expect(tall).toBeGreaterThan(scanSheetHeight(failed, false));
    expect(fittedSheetHeight(failed, false, 400, 34) - tall).toBe(100);
    expect(fittedSheetHeight(failed, true, 300, 34)).toBeGreaterThan(tall);
  });

  test("a titled sheet makes room for its header's title at larger Dynamic Type, up to its cap", () => {
    const at = (scale: number) => fittedSheetHeight({ kind: "scan" }, true, 600, 34, scale);

    expect(at(2)).toBeGreaterThan(at(1));
    expect(at(3.1)).toBe(at(2));
  });
});

describe("headingTop", () => {
  test("keeps MX-AH's gap while the heading fits, and gives way to keep the lead in view", () => {
    expect(headingTop(560, 120)).toBe(HEADING_TOP);
    expect(headingTop(300, 250)).toBe(38);
    expect(headingTop(300, 420)).toBe(HEADING_TOP_MIN);
  });
});

describe("skyShows", () => {
  // A 393pt 3x iPhone's: 304.7pt down to the hills on a sheet 422pt down.
  const { ridgeTop } = footLayout(393, 3);

  test("keeps the star while it clears the hills (MX-AH on a 852pt iPhone)", () => {
    expect(skyShows({ sheetTop: 422, ridgeTop, starBottom: 300 })).toEqual({ star: true });
  });

  test("hides the star that would stand in the hills over a tall sheet", () => {
    expect(skyShows({ sheetTop: 422, ridgeTop, starBottom: 306 })).toEqual({ star: false });
    expect(skyShows({ sheetTop: 152, ridgeTop, starBottom: 408 })).toEqual({ star: false });
  });
});
