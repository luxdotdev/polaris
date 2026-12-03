import "../../../../test/dom.testing.ts";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { standInBridge } from "../../../bridge.ts";
import { MediaTokens } from "../../../../../main/media.ts";
import type { ViewerProps } from "../index.ts";
import MediaViewer from "./index.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const file: ViewerProps["file"] = {
  hostKey: "fake",
  path: "/fixture/audio.wav",
  mimeType: "audio/wav",
  size: 10,
  read: () => {
    throw new Error("Media must stream via Main");
  },
  blob: () => {
    throw new Error("Media must never assemble a blob");
  },
};

test.each([false, true])(
  "closing revokes the real capability, including late open: %s",
  async (late) => {
    const tokens = new MediaTokens();
    let url = "";
    let resolve = () => {};

    const held = new Promise<void>((done) => {
      resolve = done;
    });

    standInBridge({
      request: async (method, input) => {
        if (method === "media.open") {
          await held;
          url = tokens.open(1, {
            size: 10,
            mimeType: "audio/wav",
            read: async () => new Uint8Array(10),
          });

          // SAFETY: this branch answers only media.open, with its exact output.
          return { ok: true, value: { url } } as never;
        }

        if (method === "media.revoke" && "url" in input) tokens.revoke(1, input.url ?? "");

        // SAFETY: the remaining request is media.revoke, whose output is null.
        return { ok: true, value: null } as never;
      },
      subscribe: () => () => {},
      onAppEvent: () => () => {},
    });
    const view = render(<MediaViewer file={file} onClose={() => {}} />);

    if (late) view.unmount();
    await act(async () => {
      resolve();
      await held;
    });

    if (!late) {
      expect(tokens.respond(new Request(url, { method: "HEAD" })).status).toBe(200);
      view.unmount();
    }

    expect(tokens.respond(new Request(url)).status).toBe(404);
  }
);

test("a disk refresh replaces the capability even when the path stays the same", async () => {
  const tokens = new MediaTokens();
  const urls: string[] = [];
  standInBridge({
    request: async (method, input) => {
      if (method === "media.open") {
        const url = tokens.open(1, {
          size: 10,
          mimeType: "audio/wav",
          read: async () => new Uint8Array(10),
        });

        urls.push(url);

        // SAFETY: this branch returns the exact media.open result.
        return { ok: true, value: { url } } as never;
      }

      if (method === "media.revoke" && "url" in input) tokens.revoke(1, input.url ?? "");

      // SAFETY: only media.revoke remains, whose output is null.
      return { ok: true, value: null } as never;
    },
    subscribe: () => () => {},
    onAppEvent: () => () => {},
  });
  const view = render(<MediaViewer file={file} onClose={() => {}} />);
  await act(async () => {
    await Promise.resolve();
  });
  const old = urls[0];

  if (!old) throw new Error("First media did not open");
  view.rerender(<MediaViewer file={{ ...file, size: 20 }} onClose={() => {}} />);
  await act(async () => {
    await Promise.resolve();
  });
  expect(tokens.respond(new Request(old)).status).toBe(404);
  const current = urls[1];

  if (!current) throw new Error("Refreshed media did not open");
  expect(tokens.respond(new Request(current, { method: "HEAD" })).status).toBe(200);
  view.unmount();
  expect(tokens.respond(new Request(current)).status).toBe(404);
});
