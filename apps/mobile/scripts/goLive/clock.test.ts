import { afterEach, expect, test } from "bun:test";
import { installPhoneClock, type PhoneClock, world } from "./clock.ts";

let clock: PhoneClock | null = null;

const install = () => (clock = installPhoneClock());

afterEach(() => {
  clock?.uninstall();
  clock = null;
});

const until = async (done: () => boolean) => {
  while (!done()) await world.sleep(1);
};

test("waking fires what fell due while asleep, in the order it was due, and nothing later", async () => {
  const phone = install();
  const fired: Array<string> = [];

  setTimeout(() => fired.push("10 min"), 600_000);
  setTimeout(() => fired.push("20 s"), 20_000);
  setTimeout(() => fired.push("5 s"), 5_000);
  phone.suspend(30_000);
  await until(() => fired.length === 2);

  expect(fired).toEqual(["5 s", "20 s"]);
  expect((phone.nextDue() ?? 0) - phone.now()).toBeWithin(500_000, 570_001);
});

test("Date.now counts the time asleep, and uninstall gives it back", () => {
  // `new Date()` still tells the real time.
  const secondsAhead = () => Math.round((Date.now() - new Date().getTime()) / 1_000);
  const phone = install();

  phone.suspend(1_200_000);
  expect(secondsAhead()).toBe(1_200);

  phone.uninstall();
  expect(secondsAhead()).toBe(0);
});

test("a cleared timer never fires, and an interval goes on after a sleep", async () => {
  const phone = install();
  let cleared = 0;
  let ticks = 0;

  clearTimeout(setTimeout(() => (cleared += 1), 1_000));
  const interval = setInterval(() => (ticks += 1), 1_000);

  phone.suspend(5_000);
  await until(() => ticks === 1);
  phone.suspend(1_000);
  await until(() => ticks === 2);
  clearInterval(interval);

  expect(cleared).toBe(0);
  expect(phone.nextDue()).toBeNull();
});
