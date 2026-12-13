import { describe, expect, test } from "bun:test";
import { createMachine, types } from "xstate";
import { createActionStore } from "./store.ts";
import { createMachineStore } from "./keyed.ts";
import { clearStores, trackStores } from "./tracked.ts";

const toggle = createMachine({
  schemas: { events: { flip: types<Record<string, never>>() } },
  initial: "off",
  states: { off: { on: { flip: () => ({ target: "on" }) } }, on: {} },
});

describe("one reset for every store", () => {
  test("clearStores clears each store made after trackStores, machine and action stores alike", async () => {
    const before = createMachineStore(toggle);

    trackStores();
    const machines = createMachineStore(toggle);
    const actions = createActionStore<string, string>({ defect: String });

    before.send("a", { type: "flip" });
    machines.send("a", { type: "flip" });
    await actions.run("r", () => Promise.resolve({ ok: true, value: "200" }));
    clearStores();

    expect([before.get("a").value, machines.get("a").value, actions.keys()]).toEqual([
      "on",
      "off",
      [],
    ]);
  });
});
