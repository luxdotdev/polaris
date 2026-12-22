import { describe, expect, test } from "bun:test";
import { type RootState, sheetRegistry, stackMounted } from "./registry.ts";

const presentation = { detents: [1], initialIndex: 0, dismissible: true, scrim: true };

const opened = () => {
  const registry = sheetRegistry();
  const closes: string[] = [];
  const onClose = () => closes.push("closed");
  const generation = registry.open("a", { presentation, onClose, children: null });

  return { registry, closes, generation, onClose };
};

describe("a sheet's openings and the screens that present them", () => {
  test("a drag down closes the sheet and tells its owner once", () => {
    const { registry, closes, generation } = opened();

    registry.dismissed("a", generation);
    registry.dismissed("a", generation);

    expect(closes).toEqual(["closed"]);
    expect(registry.get("a")?.open).toBe(false);
  });

  test("a screen going after its owner closed the sheet doesn't call onClose", () => {
    const { registry, closes, generation } = opened();

    registry.close("a");
    registry.dismissed("a", generation);

    expect(closes).toEqual([]);
  });

  test("a screen left over from an earlier opening never closes the newer one", () => {
    const { registry, closes, generation, onClose } = opened();

    registry.close("a");
    const again = registry.open("a", { presentation, onClose, children: null });
    registry.dismissed("a", generation);

    expect(closes).toEqual([]);
    expect(registry.get("a")).toMatchObject({ open: true, generation: again });
  });

  test("an update reaches an open sheet only", () => {
    const { registry } = opened();

    registry.update("a", { presentation, onClose: () => undefined, children: "new" });
    expect(registry.get("a")?.children).toBe("new");

    registry.close("a");
    registry.update("a", { presentation, onClose: () => undefined, children: "late" });
    expect(registry.get("a")?.children).toBe("new");
  });

  test("an owner that unmounts leaves nothing behind, and listeners hear each change", () => {
    const { registry } = opened();
    let heard = 0;
    const unsubscribe = registry.subscribe(() => (heard += 1));

    registry.remove("a");
    expect(registry.get("a")).toBeUndefined();
    unsubscribe();
    registry.open("a", { presentation, onClose: () => undefined, children: null });

    expect(registry.get("a")?.generation).toBe(2);
    expect(heard).toBe(1);
  });

  test("a sheet counts as open from its opening until it closes, so the composer stays up", () => {
    const { registry, generation } = opened();
    const before = registry.anyOpen();

    registry.dismissed("a", generation);

    expect([before, registry.anyOpen()]).toEqual([true, false]);
  });
});

test("a sheet open at launch waits for the root layout's stack, not the linking's first guess", () => {
  // The root's first route as the router reports it at launch: before and after the stack mounts.
  const guessed: RootState = { routes: [{ state: {} }] };
  const mounted: RootState = { routes: [{ state: { type: "stack" } }] };

  expect(stackMounted(undefined)).toBe(false);
  expect(stackMounted(guessed)).toBe(false);
  expect(stackMounted(mounted)).toBe(true);
});
