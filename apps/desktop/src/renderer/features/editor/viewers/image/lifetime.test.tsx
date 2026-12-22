import "../../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { standInBridge } from "../../../bridge.ts";
import type { ViewerProps } from "../index.ts";
import ImageViewer from "./index.tsx";

// happy-dom's URL inherits these, so there may be no own descriptor to put back.
const saved = (["createObjectURL", "revokeObjectURL"] as const).map(
  (name) => [name, Object.getOwnPropertyDescriptor(URL, name)] as const
);

afterEach(() => {
  cleanup();
  standInBridge(null);

  for (const [name, descriptor] of saved)
    if (descriptor === undefined) Reflect.deleteProperty(URL, name);
    else Object.defineProperty(URL, name, descriptor);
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
    expect(view.getByAltText("image.png").getAttribute("src")).toBe("blob:fixture-1");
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
  expect((await view.findByAltText("image.png")).getAttribute("src")).toBe("blob:replacement");
  view.unmount();
  expect(live.size).toBe(0);
});

test("a failed decode removes the image, releases its URL and shows the file notice", async () => {
  const live = new Set<string>();
  URL.createObjectURL = () => {
    live.add("blob:failed");

    return "blob:failed";
  };

  URL.revokeObjectURL = (url) => {
    live.delete(url);
  };

  standInBridge({
    request: async () => {
      // SAFETY: this fixture supplies the exact images.read output, with bytes that fail decoding.
      return {
        ok: true,
        value: { bytes: Uint8Array.of(1), width: 10, height: 20, mimeType: "image/png" },
      } as never;
    },
    subscribe: () => () => {},
    onAppEvent: () => () => {},
  });
  const view = render(<ImageViewer file={file} onClose={() => {}} />);
  const image = await view.findByAltText("image.png");
  expect(image.style.visibility).toBe("hidden");
  fireEvent.error(image);
  expect(view.getByRole("status").textContent).toContain("Couldn't show image.png");
  expect(view.container.querySelectorAll("img").length).toBe(0);
  expect(live.size).toBe(0);
});

test("refresh removes the old URL before admission and renders exactly one live image", async () => {
  const live = new Set<string>();
  let created = 0;
  URL.createObjectURL = () => {
    const url = `blob:refresh-${++created}`;
    live.add(url);

    return url;
  };

  URL.revokeObjectURL = (url) => {
    live.delete(url);
  };

  let release = () => {};

  let held = Promise.resolve();
  standInBridge({
    request: async () => {
      await held;

      // SAFETY: the viewer only calls images.read, answered with its exact output.
      return {
        ok: true,
        value: { bytes: Uint8Array.of(1), width: 10, height: 20, mimeType: "image/png" },
      } as never;
    },
    subscribe: () => () => {},
    onAppEvent: () => () => {},
  });
  const view = render(<ImageViewer file={file} onClose={() => {}} />);
  const first = await view.findByAltText("image.png");
  fireEvent.load(first);
  expect(first.style.visibility).toBe("visible");
  held = new Promise<void>((resolve) => {
    release = resolve;
  });
  view.rerender(<ImageViewer file={{ ...file }} onClose={() => {}} />);
  expect(view.container.querySelectorAll("img").length).toBe(0);
  expect(live.size).toBe(0);
  await act(async () => {
    release();
    await held;
  });
  const images = view.container.querySelectorAll("img");
  expect(images.length).toBe(1);
  expect(live.has(images[0]?.getAttribute("src") ?? "")).toBe(true);
  expect(images[0]?.getAttribute("src")).toBe("blob:refresh-2");
  expect(images[0]?.style.visibility).toBe("hidden");
});
