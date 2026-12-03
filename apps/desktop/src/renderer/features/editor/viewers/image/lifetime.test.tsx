import "../../../../test/dom.testing.ts";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { standInBridge } from "../../../bridge.ts";
import type { ViewerProps } from "../index.ts";
import ImageViewer from "./index.tsx";

const create = URL.createObjectURL.bind(URL);

const revoke = URL.revokeObjectURL.bind(URL);

afterEach(() => {
  cleanup();
  standInBridge(null);
  URL.createObjectURL = create;
  URL.revokeObjectURL = revoke;
});

const file: ViewerProps["file"] = {
  hostKey: "fake",
  path: "/fixture/image.png",
  mimeType: "image/png",
  size: 4,
  read: () => {
    throw new Error("Images must be admitted by Main");
  },
  blob: () => {
    throw new Error("Images must be admitted by Main");
  },
};

test.each([false, true])("object URL lifetime, Main read settles after close: %s", async (late) => {
  const live = new Set<string>();
  let created = 0;
  URL.createObjectURL = () => {
    const url = `blob:fixture-${++created}`;
    live.add(url);

    return url;
  };

  URL.revokeObjectURL = (url) => {
    live.delete(url);
  };

  let resolve = () => {};

  const held = new Promise<void>((done) => {
    resolve = done;
  });

  standInBridge({
    request: async () => {
      await held;

      // SAFETY: the image viewer only requests images.read; this is its admitted response shape.
      return {
        ok: true,
        value: { bytes: Uint8Array.of(1, 2, 3, 4), width: 10, height: 20, mimeType: "image/png" },
      } as never;
    },
    subscribe: () => () => {},
    onAppEvent: () => () => {},
  });
  const view = render(<ImageViewer file={file} onClose={() => {}} />);

  if (late) view.unmount();
  await act(async () => {
    resolve();
    await held;
  });

  if (!late) {
    expect(view.getByRole("img").getAttribute("src")).toBe("blob:fixture-1");
    expect(live.size).toBe(1);
    view.unmount();
  }

  expect(live.size).toBe(0);
  expect(created).toBe(late ? 0 : 1);
});

test("a file refresh recovers from a failed image read and releases the replacement", async () => {
  const live = new Set<string>();
  URL.createObjectURL = () => {
    live.add("blob:replacement");

    return "blob:replacement";
  };

  URL.revokeObjectURL = (url) => {
    live.delete(url);
  };

  let available = false;
  standInBridge({
    request: async () => {
      if (!available) return { ok: false, error: { code: "Offline", message: "Host offline" } };

      // SAFETY: the image viewer only requests images.read, with this exact output.
      return {
        ok: true,
        value: { bytes: Uint8Array.of(1), width: 10, height: 20, mimeType: "image/png" },
      } as never;
    },
    subscribe: () => () => {},
    onAppEvent: () => () => {},
  });
  const view = render(<ImageViewer file={file} onClose={() => {}} />);
  expect((await view.findByText("Host offline")).textContent).toBe("Host offline");
  available = true;
  view.rerender(<ImageViewer file={{ ...file }} onClose={() => {}} />);
  expect((await view.findByRole("img")).getAttribute("src")).toBe("blob:replacement");
  view.unmount();
  expect(live.size).toBe(0);
});
