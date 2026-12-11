import { expect, test } from "bun:test";
import { emptySynced, type SyncHandle, sync } from "./paneSync.ts";

interface Item {
  readonly id: string;
  readonly version?: number;
}

const pane = (id: string, signature = "s1") => ({ item: { id }, signature });

/** A CodeView handle whose instance mounts when `mounted` is set; it records what it holds. */
const handleOf = () => {
  const held: Array<Item> = [];
  let mounted = false;

  const handle: SyncHandle<Item> = {
    getInstance: () =>
      mounted
        ? {
            setItems: (items) => {
              held.splice(0, held.length, ...items);
            },
          }
        : undefined,
    updateItem: (item) => {
      if (!mounted) return;
      held.splice(
        held.findIndex((i) => i.id === item.id),
        1,
        item
      );
    },
    addItems: (items) => {
      if (mounted) held.push(...items);
    },
  };

  return { handle, held, mount: () => (mounted = true) };
};

test("files synced before the CodeView mounts are all drawn once it does", () => {
  const { handle, held, mount } = handleOf();
  const synced = emptySynced();

  sync(handle, synced, [pane("a.ts"), pane("b.ts")]);
  mount();
  sync(handle, synced, [pane("a.ts"), pane("b.ts"), pane("c.ts")]);

  expect(held.map((i) => i.id)).toEqual(["a.ts", "b.ts", "c.ts"]);
});

test("a mounted pane appends new files and redraws only a changed one", () => {
  const { handle, held, mount } = handleOf();
  const synced = emptySynced();

  mount();
  sync(handle, synced, [pane("a.ts"), pane("b.ts")]);
  sync(handle, synced, [pane("a.ts"), pane("b.ts", "s2"), pane("c.ts")]);

  expect(held.map((i) => `${i.id}@${i.version}`)).toEqual(["a.ts@1", "b.ts@2", "c.ts@1"]);
});
