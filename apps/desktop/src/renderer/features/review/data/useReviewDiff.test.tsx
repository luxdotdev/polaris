import "../../../test/dom.testing.ts";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { DiffSource } from "./source.ts";
import { useReviewDiff } from "./useReviewDiff.ts";

/** What the hook is rendered with. */
interface HookProps {
  readonly source: DiffSource | null;
}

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
  const initialProps: HookProps = { source: SOURCE };

  const { rerender } = renderHook(
    ({ source }: HookProps) => {
      const diff = useReviewDiff(source);

      kinds.push(diff.kind);

      return diff;
    },
    { initialProps }
  );

  expect(kinds[0]).toBe("loading");

  // Nothing to read: idle, the only state that says it waits for a source.
  kinds.length = 0;
  rerender({ source: null });
  expect(kinds.at(-1)).toBe("idle");
});
