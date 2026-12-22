import "../../../test/dom.testing.ts";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test, mock } from "bun:test";
import { standInBridge } from "../../bridge.ts";
import { BinaryViewer } from "./BinaryViewer.tsx";

await mock.module("./pdf/document.ts", () => ({
  openPdf: () => ({
    task: { promise: new Promise<never>(() => {}), onPassword: null },
    close: () => {},
  }),
  TextLayer: class {},
}));

// Each viewer's first import is slow on a cold machine; findBy waits on the lazy render alone.
await Promise.all([
  import("./hex/index.tsx"),
  import("./image/index.tsx"),
  import("./media/index.tsx"),
  import("./pdf/index.tsx"),
]);

afterEach(() => {
  cleanup();
  standInBridge(null);
});

test("a non-image, non-PDF, non-media binary lazy-loads the hex grid", async () => {
  const view = render(
    <BinaryViewer
      hostKey="host"
      path="/file.bin"
      status={{ size: 2048, mimeType: "application/zip" }}
      onClose={() => {}}
    />
  );

  const grid = await view.findByRole("grid", { name: "Hex bytes of /file.bin" });
  expect(grid.getAttribute("aria-readonly")).toBe("true");
  expect(view.queryByText("file.bin isn't text")).toBeNull();
  expect(view.queryByRole("button", { name: "Close tab" })).toBeNull();
});

test.each(["image/svg+xml", "video/mp4"])("%s lazy-loads the real viewer", async (mimeType) => {
  standInBridge({
    request: async () => ({ ok: false, error: { code: "Offline", message: "Fake host offline" } }),
    subscribe: () => () => {},
    onAppEvent: () => () => {},
  });

  const view = render(
    <BinaryViewer
      hostKey="host"
      path="/file.bin"
      status={{ size: 2048, mimeType }}
      onClose={() => {}}
    />
  );

  expect((await view.findByText("Fake host offline")).textContent).toBe("Fake host offline");
  expect(view.queryByText("file.bin isn't text")).toBeNull();

  if (mimeType === "image/svg+xml")
    expect(view.getByRole("button", { name: "Edit as text" }).textContent).toBe("Edit as text");
  else expect(view.getByText("video/mp4 · 2,048 bytes").textContent).toContain("2,048 bytes");
});

test("a PDF lazy-loads its real loading notice and closes the tab", async () => {
  let closed = false;

  const view = render(
    <BinaryViewer
      hostKey="host"
      path="/report.pdf"
      status={{ size: 2048, mimeType: "application/pdf" }}
      onClose={() => {
        closed = true;
      }}
    />
  );

  await view.findByRole("button", { name: "Close tab" });
  expect(view.getByRole("status").textContent).toContain("Opening report.pdf…");
  expect(view.queryByText("report.pdf isn't text")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Close tab" }));
  expect(closed).toBe(true);
});
