import { describe, expect, test } from "bun:test";
import { createMachine, type EventFromLogic, type SnapshotFrom, types } from "xstate";
import { createMachineStore, type EmittedOf, type MachineStore } from "./keyed.ts";

// A custom flow's own machine (as 20-6's queued → sending → sent will be).
const queue = createMachine({
  schemas: { events: { go: types<Record<string, never>>() } },
  initial: "queued",
  states: {
    queued: { on: { go: () => ({ target: "sending" }) } },
    sending: { on: { go: () => ({ target: "sent" }) } },
    sent: { type: "final" },
  },
});

// Output's front tab in small (05-2, 20-6 and front/store.ts read effects off the snapshot).
const front = createMachine({
  schemas: {
    context: types<{ readonly tab: string }>(),
    events: {
      opened: types<{ readonly tab: string; readonly panelOpen: boolean }>(),
      same: types<Record<string, never>>(),
    },
    emitted: { dot: types<{ readonly tab: string }>(), offer: types<Record<string, never>>() },
  },
  context: { tab: "home" },
  initial: "shown",
  states: {
    shown: {
      on: {
        opened: ({ event }, enq) => {
          if (event.panelOpen) {
            enq.emit({ type: "dot", tab: event.tab });

            return {};
          }

          enq.emit({ type: "offer" });

          return { context: { tab: event.tab } };
        },
        // Handled, and the context is rebuilt equal: not a change.
        same: ({ context }) => ({ context }),
      },
    },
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

  test("step returns what the machine emitted, and only a real change is kept and heard", () => {
    const store = createMachineStore(front);
    let heard = 0;

    store.subscribe(() => heard++);
    const dot = store.step("s", { type: "opened", tab: "diff", panelOpen: true });
    const kept = store.get("s");
    const same = store.step("s", { type: "same" });
    const offer = store.step("s", { type: "opened", tab: "diff", panelOpen: false });

    expect({
      dot: [dot.handled, dot.changed, dot.emitted],
      same: [same.handled, same.changed, same.emitted, store.get("s") === offer.snapshot],
      offer: [offer.handled, offer.changed, offer.emitted, offer.snapshot.context.tab],
      unchangedKeepsIdentity: dot.snapshot === kept,
      heard,
    }).toEqual({
      dot: [true, false, [{ type: "dot", tab: "diff" }]],
      same: [true, false, [], true],
      offer: [true, true, [{ type: "offer" }], "diff"],
      unchangedKeepsIdentity: true,
      heard: 1,
    });
  });

  test("forgetSettled drops only keys in a final state, of those asked", () => {
    const store = createMachineStore(queue);

    for (const key of ["a/1", "a/2", "b/1"]) {
      store.send(key, { type: "go" });
      store.send(key, { type: "go" });
    }

    store.send("a/3", { type: "go" });
    store.forgetSettled((key) => key.startsWith("a/"));

    expect(["a/1", "a/2", "a/3", "b/1"].map((key) => store.get(key).value)).toEqual([
      "queued",
      "queued",
      "sending",
      "sent",
    ]);
  });

  test("rekey moves a record's snapshot to its new key, replaces the old one there, and frees the old key", () => {
    const store = createMachineStore(queue);
    let heard = 0;

    store.send("draft", { type: "go" });
    store.send("saved", { type: "go" });
    store.send("saved", { type: "go" });
    store.subscribe(() => heard++);
    store.rekey("draft", "saved");
    store.send("saved", { type: "go" });

    expect([store.get("draft").value, store.get("saved").value, heard]).toEqual([
      "queued",
      "sent",
      2,
    ]);
  });

  test("rekey onto itself changes nothing and isn't heard", () => {
    const store = createMachineStore(queue);
    let heard = 0;

    store.send("a", { type: "go" });
    const before = store.get("a");

    store.subscribe(() => heard++);
    store.rekey("a", "a");

    expect([store.get("a") === before, heard]).toEqual([true, 0]);
  });

  test("rekey from a key never sent to leaves `to` fresh", () => {
    const store = createMachineStore(queue);

    store.send("saved", { type: "go" });
    store.rekey("never-sent", "saved");

    expect(store.get("saved").value).toBe("queued");
  });

  // A reusable machine (acceptRunMachine's `done`, claimReviewMachine's `settled`): never final.
  const reusable = createMachine({
    schemas: {
      events: { go: types<Record<string, never>>(), again: types<Record<string, never>>() },
    },
    initial: "idle",
    states: {
      idle: { on: { go: () => ({ target: "running" }) } },
      running: { on: { go: () => ({ target: "settled" }) } },
      settled: { on: { again: () => ({ target: "running" }) } },
    },
  });

  test("forgetSettled takes the machine's own rule for settled, when no state is final", () => {
    const store = createMachineStore(reusable);

    store.send("done", { type: "go" });
    store.send("done", { type: "go" });
    store.send("busy", { type: "go" });
    store.forgetSettled();
    const byFinal = [store.get("done").value, store.get("busy").value];

    store.forgetSettled(undefined, (s) => s.value === "settled");

    expect([byFinal, [store.get("done").value, store.get("busy").value]]).toEqual([
      ["settled", "running"],
      ["idle", "running"],
    ]);
  });

  test("step's emitted events keep the machine's own types", () => {
    const store = createMachineStore(front);

    // Type-level: xstate's `EmittedFrom` answers any event here, which this assignment refuses.
    const emitted: ReadonlyArray<
      { readonly type: "dot"; readonly tab: string } | { type: "offer" }
    > = store.step("s", { type: "opened", tab: "diff", panelOpen: true }).emitted;

    const tabs = emitted.flatMap((e) => (e.type === "dot" ? [e.tab] : []));

    expect(tabs).toEqual(["diff"]);
  });

  test("EmittedOf a machine with no emitted schema is any event, as xstate defaults it", () => {
    const none: ReadonlyArray<EmittedOf<typeof queue>> = [{ type: "anything" }, { type: "else" }];

    expect(none).toHaveLength(2);
  });

  test("keys lists the keys with a snapshot of their own, and follows forget and rekey", () => {
    const store = createMachineStore(queue);

    store.send("a", { type: "go" });
    store.send("b", { type: "go" });
    store.send("c", { type: "go" });
    const sent = store.keys();

    store.forget("b");
    store.rekey("a", "d");

    expect([sent, store.keys(), (store.get("never"), store.keys())]).toEqual([
      ["a", "b", "c"],
      ["c", "d"],
      ["c", "d"],
    ]);
  });

  test("MachineStore<S, E> holds a store for a machine that emits nothing", () => {
    // Type-level: with `X = never` this assignment fails to typecheck (EmittedFrom is EventObject).
    const typed: MachineStore<
      SnapshotFrom<typeof queue>,
      EventFromLogic<typeof queue>
    > = createMachineStore(queue);

    expect(typed.step("a", { type: "go" }).emitted).toEqual([]);
  });
});
