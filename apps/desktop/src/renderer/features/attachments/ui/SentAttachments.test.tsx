import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { inHost } from "./host.testing.tsx";
import { type SentAttachment, SentAttachments } from "./SentAttachments.tsx";

let fake: FakeBridge;

let reads = 0;

beforeEach(() => {
  fake = installFakeBridge();
  reads = 0;
  // The staged file was cleared on the Host (Settings → Attachments → Clear now).
  fake.answer("files.read", () => {
    reads += 1;

    return { ok: false, error: { code: "Unknown", message: "ENOENT: no such file" } };
  });
});

/** A read held open by a test, answered when the test ends so nothing is left pending. */
let held: Array<() => void> = [];

const caches = Object.getOwnPropertyDescriptor(globalThis, "caches");

afterEach(async () => {
  await act(async () => {
    for (const release of held) release();
  });
  held = [];
  cleanup();
  standInBridge(null);

  if (caches === undefined) Reflect.deleteProperty(globalThis, "caches");
  else Object.defineProperty(globalThis, "caches", caches);
});

let ids = 0;

const image = (): SentAttachment => ({
  id: `att-${++ids}`,
  name: "screenshot.png",
  mimeType: "image/png",
  size: 2048,
  hostPath: `/staged/att-${ids}.png`,
  width: 640,
  height: 480,
});

test("a cleared image says No preview and doesn't open a viewer that would load forever", async () => {
  await act(async () => {
    render(inHost(<SentAttachments hostKey="mac" attachments={[image()]} />).tree);
  });

  await screen.findByText("No preview");
  const button = screen.getByTestId("sent-image");

  expect(button.getAttribute("data-state")).toBe("failed");

  await act(async () => {
    fireEvent.click(button);
  });

  expect(screen.queryByTestId("attachment-viewer")).toBeNull();
});

test("the viewer of an image the Host can't read says so instead of loading forever", async () => {
  const gone = { ok: false as const, error: { code: "Unknown", message: "ENOENT: no such file" } };

  // The thumbnail's read is still on the way when the viewer opens; the full read is refused.
  fake.answer("files.read", () => {
    reads += 1;

    return reads === 1 ? new Promise((resolve) => held.push(() => resolve(gone))) : gone;
  });

  await act(async () => {
    render(inHost(<SentAttachments hostKey="mac" attachments={[image()]} />).tree);
  });

  await act(async () => {
    fireEvent.click(screen.getByTestId("sent-image"));
  });

  const viewer = await screen.findByTestId("attachment-viewer");

  await waitFor(() => expect(reads).toBe(2));
  await waitFor(() =>
    expect(viewer.textContent).toContain("Couldn't read this image from its host")
  );
  expect(viewer.textContent).not.toContain("Opening the image");
});

test("the viewer of an unreadable image with a preview shows the preview and says why", async () => {
  // The thumbnail was kept from an earlier read; the staged file is gone from the Host now.
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    value: {
      open: async () => ({
        match: async () => new Response(new Blob(["thumb"], { type: "image/webp" })),
        put: async () => undefined,
      }),
    },
  });

  await act(async () => {
    render(inHost(<SentAttachments hostKey="mac" attachments={[image()]} />).tree);
  });
  await waitFor(() =>
    expect(screen.getByTestId("sent-image").getAttribute("data-state")).toBe("ready")
  );
  // The kept preview shows in the thumbnail as it is, not dimmed as a stand-in.
  const thumb = screen.getByTestId("sent-image").querySelector("img");

  expect(thumb?.className.includes("opacity-60")).toBe(false);
  await act(async () => {
    fireEvent.click(screen.getByTestId("sent-image"));
  });

  const viewer = await screen.findByTestId("attachment-viewer");

  await waitFor(() =>
    expect(viewer.textContent).toContain(
      "Showing the preview: couldn't read this image from its host"
    )
  );
  expect(viewer.querySelector("img")).not.toBeNull();

  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  await waitFor(() =>
    expect(document.activeElement === screen.getByTestId("sent-image")).toBe(true)
  );
  expect(screen.queryByTestId("attachment-viewer")).toBeNull();
});
