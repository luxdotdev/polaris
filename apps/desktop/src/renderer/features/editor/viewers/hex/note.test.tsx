import "../../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { BinaryFile } from "../index.ts";
import Viewer from "./index.tsx";

const saved = Object.getOwnPropertyDescriptor(navigator, "clipboard");

let written: string[];

beforeEach(() => {
  written = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void written.push(text) },
  });
});

afterEach(() => {
  cleanup();

  if (saved === undefined) Reflect.deleteProperty(navigator, "clipboard");
  else Object.defineProperty(navigator, "clipboard", saved);
});

/** A file whose reads wait for `open()` once `hold` is set: the grid reads freely first. */
const gatedFile = (size: number) => {
  let hold = false;
  const waiting: Array<() => void> = [];

  const file: BinaryFile = {
    hostKey: "fixture",
    path: "/firmware.bin",
    size,
    mimeType: "application/octet-stream",
    read: async (offset, length) => {
      if (hold) await new Promise<void>((resolve) => waiting.push(resolve));

      return Uint8Array.from({ length }, (_, index) => (offset + index) % 256);
    },
    blob: async () => {
      throw new Error("Whole-file read forbidden");
    },
  };

  return {
    file,
    hold: () => void (hold = true),
    open: () => {
      hold = false;

      for (const resolve of waiting.splice(0)) resolve();
    },
  };
};

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

test("a selection made after a copy shows its own count, not the copy's note (06-2)", async () => {
  const screen = render(<Viewer file={gatedFile(64).file} onClose={() => {}} />);
  await settle();
  const grid = screen.getByRole("grid");
  fireEvent.keyDown(grid, { key: "ArrowRight" });
  fireEvent.click(screen.getByRole("button", { name: "Copy hex" }));
  await settle();
  expect(screen.getByRole("status").textContent).toBe("Copied as hex");
  fireEvent.keyDown(grid, { key: "ArrowRight", shiftKey: true });

  expect(screen.getByRole("status").textContent).toBe("2 bytes selected · 0x00000002");
});

test("Escape during a copy drops it: nothing reaches the clipboard or says Copied (06-2)", async () => {
  const gated = gatedFile(64);
  const screen = render(<Viewer file={gated.file} onClose={() => {}} />);
  await settle();
  const grid = screen.getByRole("grid");
  fireEvent.keyDown(grid, { key: "ArrowRight" });
  gated.hold();
  fireEvent.click(screen.getByRole("button", { name: "Copy hex" }));
  await settle();
  expect(screen.getByRole("status").textContent).toBe("Copying…");
  fireEvent.keyDown(grid, { key: "Escape" });
  gated.open();
  await settle();

  expect(written).toEqual([]);
  expect(screen.getByRole("status").textContent).toBe("No bytes selected");
});

test("a bad offset's note goes with the next selection (06-2)", async () => {
  const screen = render(<Viewer file={gatedFile(64).file} onClose={() => {}} />);
  await settle();
  fireEvent.change(screen.getByLabelText("Go to offset"), { target: { value: "0x999" } });
  fireEvent.click(screen.getByRole("button", { name: "Go" }));
  expect(screen.getByRole("status").textContent).toContain("within the file");
  fireEvent.keyDown(screen.getByRole("grid"), { key: "ArrowRight" });

  expect(screen.getByRole("status").textContent).toBe("1 byte selected · 0x00000001");
});
