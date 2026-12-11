import { describe, expect, test } from "bun:test";
import { createMachine, types } from "xstate";
import { createMachineStore } from "./keyed.ts";

// A custom flow's own machine (as 20-6's queued → sending → sent will be).
const queue = createMachine({
  schemas: { events: { go: types<Record<string, never>>() } },
  initial: "queued",
  states: {
    queued: { on: { go: () => ({ target: "sending" }) } },
    sending: { on: { go: () => ({ target: "sent" }) } },
    sent: {},
  },
});

describe("a keyed store for any machine", () => {
  test("each key steps on its own and a step the machine ignores reports false", () => {
    const store = createMachineStore(queue);
    let heard = 0;

    store.subscribe(() => heard++);
    store.send("a", { type: "go" });
    store.send("a", { type: "go" });

    expect([
      store.get("a").value,
      store.get("b").value,
      store.send("a", { type: "go" }),
      heard,
    ]).toEqual(["sent", "queued", false, 2]);
  });
});
