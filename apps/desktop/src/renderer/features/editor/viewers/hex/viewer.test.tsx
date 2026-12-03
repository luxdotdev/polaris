import "../../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { BinaryFile } from "../index.ts";
import { setClientPlatform } from "../../../../../shared/platform.ts";
import { FIELD_CHORDS, keymapFor, reservedFor } from "../../../../../shared/keymap.ts";
import { parseChord, platformChordKey, keyPlatformOf } from "../../../../../shared/chord.ts";
import Viewer from "./index.tsx";

afterEach(() => {
  cleanup();
  setClientPlatform(null);
});

const fixture = (size: number): BinaryFile => ({
  hostKey: "fixture",
  path: "/firmware.bin",
  size,
  mimeType: "application/octet-stream",
  read: async (offset, length) => Uint8Array.from({ length }, (_, index) => (offset + index) % 256),
  blob: async () => {
    throw new Error("Whole-file read forbidden");
  },
});

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

test("navigates an 8 GiB file with bounded DOM, extends selection, and jumps past 4 GiB", async () => {
  const screen = render(<Viewer file={fixture(8 * 1024 ** 3)} onClose={() => {}} />);
  await settle();
  const grid = screen.getByRole("grid");
  expect(screen.getAllByRole("row").length).toBeLessThan(40);
  fireEvent.keyDown(grid, { key: "End" });
  await settle();
  expect(screen.getByRole("status").textContent).toContain("0x1ffffffff");
  expect(screen.getAllByRole("rowheader").at(-1)?.textContent).toBe("1fffffff0");
  fireEvent.keyDown(grid, { key: "ArrowLeft", shiftKey: true });
  expect(screen.getByRole("status").textContent).toContain("2 bytes selected");
  expect(screen.getAllByRole("gridcell", { selected: true })).toHaveLength(2);
  const input = screen.getByLabelText("Go to offset");
  fireEvent.keyDown(grid, { key: "L", code: "KeyL", metaKey: true, shiftKey: true });
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "0x100000010" } });
  fireEvent.click(screen.getByRole("button", { name: "Go" }));
  await settle();
  expect(screen.getByRole("status").textContent).toContain("0x100000010");
  expect(screen.getAllByRole("gridcell", { selected: true })[0]?.getAttribute("aria-label")).toBe(
    "Offset 100000010, 10, non-printable"
  );
});

test("selecting ASCII highlights the corresponding hex bytes and rejects out-of-file offsets", async () => {
  const screen = render(<Viewer file={fixture(19)} onClose={() => {}} />);
  await settle();
  const ascii = screen.container.querySelector('[aria-hidden="true"].border-hairline span');

  if (!ascii) throw new Error("Missing ASCII gutter");
  fireEvent.pointerDown(ascii);
  const cells = screen.getAllByRole("gridcell");
  const third = cells[2];

  if (!third) throw new Error("Missing third byte");
  fireEvent.pointerDown(third, { shiftKey: true });
  expect(screen.getAllByRole("gridcell", { selected: true })).toHaveLength(3);
  expect(ascii.classList.contains("bg-fill-selected")).toBe(true);
  fireEvent.change(screen.getByLabelText("Go to offset"), { target: { value: "19" } });
  fireEvent.click(screen.getByRole("button", { name: "Go" }));
  expect(screen.getByRole("status").textContent).toContain("within the file");
});

test("empty files expose an empty state without copy actions", async () => {
  const screen = render(<Viewer file={fixture(0)} onClose={() => {}} />);
  await settle();
  expect(screen.getByText("Empty file").textContent).toBe("Empty file");
  expect(screen.queryByRole("button", { name: "Copy hex" })).toBeNull();
  expect(screen.queryAllByRole("row")).toHaveLength(0);
});

test("idle chrome separates human-readable facts and exposes copying only for a selection", async () => {
  const screen = render(<Viewer file={fixture(8 * 1024 ** 3)} onClose={() => {}} />);
  await settle();
  expect(screen.getByText("application/octet-stream · 8.6 GB").title).toContain(
    "8,589,934,592 bytes"
  );
  expect(screen.getByLabelText("Go to offset").getAttribute("placeholder")).toBe("0x…");
  expect(screen.queryByRole("button", { name: "Close tab" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy hex" })).toBeNull();
  expect(screen.queryAllByRole("gridcell", { selected: true })).toHaveLength(0);
  const grid = screen.getByRole("grid");
  const help = screen.getByText(/Arrow keys move;/);
  expect(help.className).toBe("sr-only");
  expect(grid.getAttribute("aria-describedby")).toBe(help.id);
  fireEvent.keyDown(grid, { key: "ArrowRight" });
  expect(screen.getByRole("button", { name: "Copy hex" }).hasAttribute("disabled")).toBe(false);
  fireEvent.keyDown(grid, { key: "Escape" });
  expect(screen.queryByRole("button", { name: "Copy hex" })).toBeNull();
  expect(screen.queryAllByRole("gridcell", { selected: true })).toHaveLength(0);
});

test.each([{ platform: "darwin" }, { platform: "linux" }, { platform: "win32" }] satisfies Array<{
  platform: "darwin" | "linux" | "win32";
}>)("offset shortcut uses only the primary modifier on $platform", async ({ platform }) => {
  setClientPlatform(platform);
  const screen = render(<Viewer file={fixture(19)} onClose={() => {}} />);
  await settle();
  const grid = screen.getByRole("grid");
  const input = screen.getByLabelText("Go to offset");
  grid.focus();
  fireEvent.keyDown(grid, {
    key: "L",
    code: "KeyL",
    shiftKey: true,
    metaKey: platform !== "darwin",
    ctrlKey: platform === "darwin",
  });
  expect(document.activeElement).toBe(grid);
  fireEvent.keyDown(grid, {
    key: "L",
    code: "KeyL",
    shiftKey: true,
    metaKey: platform === "darwin",
    ctrlKey: platform !== "darwin",
  });
  expect(document.activeElement).toBe(input);
  expect(input.title).toContain(platform === "darwin" ? "Go to offset (" : "Ctrl+Shift+L");
  const keyPlatform = keyPlatformOf(platform);

  const chord = platformChordKey(parseChord(FIELD_CHORDS.goToOffset), keyPlatform);

  const keys = [
    ...keymapFor(keyPlatform).flatMap((binding) => binding.keys),
    ...reservedFor(keyPlatform),
  ];

  expect(keys.some((key) => platformChordKey(parseChord(key), keyPlatform) === chord)).toBe(false);
});
