import { expect, test } from "bun:test";
import { PlacementController } from "./controller.ts";
import { input } from "./fixtures.testing.ts";

test("A failed side falls back once, then Off; reprobe recovers", async () => {
  const controller = new PlacementController();
  await controller.probe(async () => input());
  const sides: string[] = [];
  expect(
    await controller
      .run(async (target) => {
        sides.push(target.side);
        throw new Error("unavailable");
      }, new AbortController().signal)
      .then(
        () => false,
        () => true
      )
  ).toBe(true);
  expect(sides).toEqual(["client", "host"]);
  expect(controller.state.value).toBe("off");
  await controller.probe(async () => input());
  expect(await controller.run(async (target) => target.side, new AbortController().signal)).toBe(
    "client"
  );
});

test("A late Client failure retries on the Host without turning placement Off", async () => {
  const controller = new PlacementController();
  await controller.probe(async () => input());
  const { promise, reject } = Promise.withResolvers<never>();
  const signal = new AbortController().signal;
  const late = controller.run(async ({ side }) => (side === "client" ? promise : side), signal);

  const first = await controller.run(async ({ side }) => {
    if (side === "client") throw new Error("Client unavailable");

    return side;
  }, signal);

  expect(first).toBe("host");

  reject(new Error("Client unavailable"));
  expect(await late).toBe("host");
  expect(controller.state.context.serving?.side).toBe("host");
});

test("Cancellation never degrades a side; explicit override never falls back", async () => {
  const controller = new PlacementController();
  await controller.probe(async () => input());
  const abort = new AbortController();
  expect(
    await controller
      .run(async () => {
        abort.abort();
        throw new Error("cancelled");
      }, abort.signal)
      .then(
        () => false,
        () => true
      )
  ).toBe(true);
  expect(controller.state.value).toBe("serving");
  await controller.probe(async () => ({ ...input(), override: "client" }));
  const sides: string[] = [];
  expect(
    await controller
      .run(async (target) => {
        sides.push(target.side);
        throw new Error("failed");
      }, new AbortController().signal)
      .then(
        () => false,
        () => true
      )
  ).toBe(true);
  expect(sides).toEqual(["client"]);
  expect(controller.state.value).toBe("off");
});

test.each(["success", "failure"] as const)(
  "A run from an older probe cannot move a newer placement (late %s)",
  async (outcome) => {
    const controller = new PlacementController();
    await controller.probe(async () => input());
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const late = controller.run(async () => promise, new AbortController().signal);

    await controller.probe(async () => input());

    if (outcome === "success") resolve("client");
    else reject(new Error("Client unavailable"));

    expect(
      await late.then(
        () => "resolved",
        () => "rejected"
      )
    ).toBe("rejected");
    expect(controller.state.value).toBe("serving");
    expect(controller.state.context.serving?.side).toBe("client");
  }
);

test("A late probe cannot undo Off", async () => {
  const controller = new PlacementController();
  let resolve: (value: ReturnType<typeof input>) => void = () => {};

  const pending = controller.probe(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );

  controller.off();
  resolve(input());
  await pending;
  expect(controller.state.value).toBe("off");
});
