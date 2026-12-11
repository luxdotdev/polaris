import "../../../test/dom.testing.ts";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { DiffSource } from "./source.ts";
import { useReviewDiff } from "./useReviewDiff.ts";

const SOURCE: DiffSource = { hostKey: "h1", cwd: "/code/atlas", sections: [], key: "h1:a1" };

beforeEach(() => {
  installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

test("a diff with a source to read is read from the first render, never idle", () => {
  const kinds: Array<string> = [];

  const { rerender } = renderHook(
    ({ source }: { readonly source: DiffSource | null }) => {
      const diff = useReviewDiff(source);

      kinds.push(diff.kind);

      return diff;
    },
    { initialProps: { source: SOURCE } }
  );

  expect(kinds[0]).toBe("loading");

  // Nothing to read: idle, the only state that says it waits for a source.
  kinds.length = 0;
  rerender({ source: null });
  expect(kinds.at(-1)).toBe("idle");
});
