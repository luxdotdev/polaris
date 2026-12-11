import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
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

afterEach(cleanup);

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
    render(<SentAttachments hostKey="mac" attachments={[image()]} />);
  });

  const thumb = await screen.findByText("No preview");
  const button = screen.getByTestId("sent-image");

  expect(thumb).toBeTruthy();
  expect(button.getAttribute("data-state")).toBe("failed");

  await act(async () => {
    fireEvent.click(button);
  });

  expect(screen.queryByTestId("attachment-viewer")).toBeNull();
});

test("the viewer of an image the Host can't read says so instead of loading forever", async () => {
  const gone = { ok: false as const, error: { code: "Unknown", message: "ENOENT: no such file" } };
  let releaseThumb = () => {};

  // The thumbnail's read is still on the way when the viewer opens; the full read is refused.
  fake.answer("files.read", () => {
    reads += 1;

    return reads === 1 ? new Promise((resolve) => (releaseThumb = () => resolve(gone))) : gone;
  });

  await act(async () => {
    render(<SentAttachments hostKey="mac" attachments={[image()]} />);
  });

  await act(async () => {
    fireEvent.click(screen.getByTestId("sent-image"));
  });

  const viewer = await screen.findByTestId("attachment-viewer");

  await waitFor(() => expect(reads).toBe(2));
  await waitFor(() =>
    expect(viewer.textContent).toContain("Couldn't read this image from its Host")
  );
  expect(viewer.textContent).not.toContain("Loading the image");

  await act(async () => releaseThumb());
});
