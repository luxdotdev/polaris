import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { BinaryViewer } from "./BinaryViewer.tsx";

afterEach(cleanup);

test.each(["image/svg+xml", "application/pdf", "video/mp4"])(
  "%s opens its lazy placeholder and closes the tab",
  async (mimeType) => {
    let closed = false;

    const view = render(
      <BinaryViewer
        hostKey="host"
        path="/file.bin"
        status={{ size: 2048, mimeType }}
        onClose={() => {
          closed = true;
        }}
      />
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.getByRole("status").textContent).toContain("file.bin isn't text");
    expect(view.getByRole("status").textContent).toContain("2 KB");
    fireEvent.click(view.getByRole("button", { name: "Close tab" }));
    expect(closed).toBe(true);
  }
);

test("a non-image, non-PDF, non-media binary lazy-loads the hex grid and closes the tab", async () => {
  let closed = false;

  const view = render(
    <BinaryViewer
      hostKey="host"
      path="/file.bin"
      status={{ size: 2048, mimeType: "application/zip" }}
      onClose={() => {
        closed = true;
      }}
    />
  );

  const grid = await view.findByRole("grid", { name: "Hex bytes of /file.bin" });
  expect(grid.getAttribute("aria-readonly")).toBe("true");
  expect(view.queryByText("file.bin isn't text")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Close tab" }));
  expect(closed).toBe(true);
});
