import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { ProfileDetail } from "@polaris/protocol";
import { eachVisibleFrame, flameLayout } from "../../model/profile/flame.ts";
import { profileSelection, selectProfile } from "../../model/profile/store.ts";
import { FIXTURE_CHECKOUT } from "../../preview/fixtures.ts";
import { fixtureProfilesApi, LEDGER_PROFILE } from "../../preview/profiles.ts";
import { readFileSync } from "node:fs";
import { drawFlame, frameShades, type Palette } from "./flameDraw.ts";
import { AT, mountProfiles } from "./profiles.testing.tsx";

afterEach(cleanup);

const ledgerDetail = async (): Promise<ProfileDetail> => {
  const got = await fixtureProfilesApi().get(AT, LEDGER_PROFILE.id);

  if (!got.ok) throw new Error("the ledger fixture reads");

  return got.value;
};

const openLedger = async () => {
  mountProfiles();
  await screen.findByTestId("waterfall");
  act(() => selectProfile(AT, LEDGER_PROFILE));

  return screen.findByTestId("flame-chart");
};

test("a frame chosen by keyboard outside the shown range brings it into view", async () => {
  const layout = flameLayout(await ledgerDetail());
  const chart = await openLedger();

  // The chart opens on 11,700–12,400 ms (the open trace's stretch); Left reaches the GC before.
  fireEvent.keyDown(chart, { key: "ArrowDown" });
  fireEvent.keyDown(chart, { key: "ArrowLeft" });
  const { frame, window } = profileSelection(AT);

  if (frame === null || window === null) throw new Error("a frame is selected and shown");

  expect(layout.start[frame] ?? 0).toBeLessThan(11_700);
  expect((layout.start[frame] ?? 0) < window.to && (layout.end[frame] ?? 0) > window.from).toBe(
    true
  );
  expect(window.to - window.from).toBe(700);
});

test("the frame chosen on the canvas is announced to assistive technology", async () => {
  const chart = await openLedger();

  fireEvent.keyDown(chart, { key: "ArrowDown" });
  const announce = screen.getByTestId("profile-frame-announce");

  expect(announce.getAttribute("aria-live")).toBe("polite");
  expect(announce.textContent).toMatch(/^recalculateOverdue · overdue\.ts:30 · .+ · level 1$/);
});

test("dragging the whole recording never shows time before it started", async () => {
  const chart = await openLedger();

  fireEvent.keyDown(chart, { key: "0" });
  expect(profileSelection(AT).window).toEqual({ from: 0, to: 12_400 });

  fireEvent.pointerDown(chart, { clientX: 100, pointerId: 1 });
  fireEvent.pointerMove(chart, { clientX: 140, pointerId: 1 });
  fireEvent.pointerUp(chart, { clientX: 140, pointerId: 1 });

  expect(profileSelection(AT).window).toEqual({ from: 0, to: 12_400 });
  // Showing all of it, Escape has no zoom to clear and leaves the window alone.
  fireEvent.keyDown(chart, { key: "Escape" });
  expect(profileSelection(AT).window).toEqual({ from: 0, to: 12_400 });
});

/** Where the ledger fixture's functions live, as a reader of the fixture would sort them. */
const LEDGER_ORIGINS = new Map(
  Object.entries({
    recalculateOverdue: "own",
    computeTotals: "own",
    convertCurrency: "own",
    fetchRate: "own",
    round: "own",
    "undici.request": "dependency",
    "tls.connect": "runtime",
    handshake: "runtime",
    writeHead: "runtime",
    "JSON.parse": "runtime",
    "(garbage collector)": "runtime",
    "(idle)": "idle",
  })
);

const recordingCanvas = (fills: Array<string>) => {
  const context = {
    fillStyle: "",
    font: "",
    textBaseline: "",
    setTransform: () => undefined,
    clearRect: () => undefined,
    measureText: () => ({ width: 7 }),
    fillText: () => undefined,
    fillRect(this: { fillStyle: string }) {
      fills.push(this.fillStyle);
    },
  };

  const canvas = document.createElement("canvas");

  // happy-dom has no 2D context; drawFlame uses only these members of one.
  Object.assign(canvas, {
    getBoundingClientRect: () => new DOMRect(0, 0, 1200, 140),
    getContext: () => context,
  });

  return canvas;
};

test("each frame is filled by where its code lives, and the selected one stays text-default", async () => {
  const detail = await ledgerDetail();
  const layout = flameLayout(detail);

  const palette: Palette = {
    fills: {
      own: ["own-a", "own-b"],
      dependency: ["dependency-a"],
      runtime: ["runtime-a", "runtime-b"],
      idle: ["idle-a"],
    },
    selected: "selected",
    label: "label",
    selectedLabel: "selected-label",
    mark: "mark",
    font: "11px mono",
  };

  const window = { from: 0, to: 12_400 };

  const selected = detail.nodes.findIndex(
    (node) => detail.hotFunctions[node.functionIndex]?.name === "fetchRate"
  );

  const fills: Array<string> = [];
  const scene = { detail, layout, window, top: 0, rows: 6, frame: selected, mark: null };

  drawFlame(recordingCanvas(fills), palette, { ...scene, checkout: FIXTURE_CHECKOUT.checkout });
  const expected: Array<string> = [];

  eachVisibleFrame(layout, { window, width: 1200, top: 0, rows: 6 }, (node) => {
    const name = detail.hotFunctions[layout.functionOf[node] ?? -1]?.name ?? "";

    expected.push(node === selected ? "selected" : (LEDGER_ORIGINS.get(name) ?? "?"));
  });

  expect(fills.map((fill) => fill.replace(/-[ab]$/, ""))).toEqual(expected);
  expect(new Set(expected)).toEqual(new Set(["own", "dependency", "runtime", "idle", "selected"]));
});

const STYLES = new URL("../../../../../../../../packages/ui/src/styles/", import.meta.url);

const css = (file: string) => readFileSync(new URL(file, STYLES), "utf8");

type Rgb = readonly [number, number, number];

const rgbOf = (hex: string): Rgb => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];

/** A token's [light, dark] arms in `source`, as tokens.css and theme.css write them. */
const arms = (source: string, name: string): [Rgb, Rgb] => {
  const match = new RegExp(`--color-${name}: light-dark\\((#[0-9a-f]{6}), (#[0-9a-f]{6})\\)`).exec(
    source
  );

  if (match?.[1] === undefined || match[2] === undefined) throw new Error(`no ${name} pair`);

  return [rgbOf(match[1]), rgbOf(match[2])];
};

const luminance = (rgb: Rgb | ReadonlyArray<number>) => {
  const [r = 0, g = 0, b = 0] = rgb.map((c) => {
    const v = c / 255;

    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });

  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: Rgb | ReadonlyArray<number>, b: Rgb | ReadonlyArray<number>) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);

  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
};

const parsed = (fill: string) => (fill.match(/\d+/g) ?? []).map(Number);

test.each([
  ["Moonlit", 1, css("tokens.css")],
  ["Midnight", 1, css("theme.css").slice(css("theme.css").lastIndexOf('[data-theme="midnight"]'))],
  ["light", 0, css("tokens.css")],
] as const)(
  "in %s every frame's label keeps 4.5:1 and idle is fainter than runtime",
  (_, arm, ground) => {
    const tokens = css("tokens.css");
    const panel = arms(ground, "panel")[arm];
    const text = arms(tokens, "text-default")[arm];

    const fills = (origin: "own" | "dependency" | "runtime" | "idle") =>
      frameShades(origin, arms(tokens, `flame-${origin}`)[arm], panel, arm === 1).map(parsed);

    for (const origin of ["own", "dependency", "runtime", "idle"] as const) {
      for (const fill of fills(origin)) expect(contrast(fill, text)).toBeGreaterThanOrEqual(4.5);
    }

    const [idle = []] = fills("idle");

    for (const fill of fills("runtime"))
      expect(contrast(fill, panel)).toBeGreaterThan(contrast(idle, panel));
  }
);
