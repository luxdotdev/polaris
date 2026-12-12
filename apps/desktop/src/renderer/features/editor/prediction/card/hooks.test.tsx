import "../../../../test/dom.testing.ts";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, test } from "bun:test";
import { installFakeBridge } from "../../../../test/bridge.testing.ts";
import { polaris, standInBridge } from "../../../bridge.ts";
import { useMemoryLine } from "./hooks.ts";

beforeAll(() => {
  if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

test("a target that isn't probed shows no memory line from the one before it (05-5)", async () => {
  installFakeBridge().answerOk("prediction.resources.get", {
    processes: 0,
    rssBytes: 0,
    servers: [],
  });
  const api = polaris();

  const { result, rerender } = renderHook(
    ({ wanted }: { readonly wanted: boolean }) => useMemoryLine(api, true, wanted, "This Mac"),
    { initialProps: { wanted: true } }
  );

  await waitFor(() => expect(result.current).toBe("No model server running on this Mac"));
  rerender({ wanted: false });

  expect(result.current).toBeNull();
});
