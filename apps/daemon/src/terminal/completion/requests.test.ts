import { expect, test } from "bun:test";
import { TerminalCompletionError, TerminalId } from "@polaris/protocol";
import { timedOut } from "./errors.ts";
import { GeneratorRequests, type Retirement } from "./requests.ts";

const notRetired = new TerminalCompletionError({ message: "Generator could not retire" });

const completed = async (): Promise<Retirement<string>> => ({ retired: true, result: "ran" });

test("replacement and capacity stay blocked until the earlier tree is confirmed retired", async () => {
  const requests = new GeneratorRequests<string>();
  const id = TerminalId.make("term_test");
  const signal = new AbortController().signal;
  const ended = new AbortController().signal;
  const started = Promise.withResolvers<void>();
  const drained = Promise.withResolvers<boolean>();
  const retire = Promise.withResolvers<{ retired: false; whenRetired: Promise<boolean> }>();

  const active = requests.run(
    id,
    "first",
    async () => {
      started.resolve();

      return retire.promise;
    },
    signal,
    ended
  );

  await started.promise;
  const replacement = requests.run(id, "first", completed, signal, ended);
  retire.resolve({ retired: false, whenRetired: drained.promise });
  expect(await active).toEqual(notRetired);
  expect(await replacement).toEqual(notRetired);
  expect(await requests.run(id, "first", completed, signal, ended)).toEqual(notRetired);

  const hold = Promise.withResolvers<Retirement<string>>();
  const second = requests.run(id, "second", () => hold.promise, signal, ended);
  expect(await requests.run(id, "third", completed, signal, ended)).toEqual(
    new TerminalCompletionError({ message: "Too many generators are running" })
  );

  drained.resolve(true);
  await drained.promise;
  expect(await requests.run(id, "first", completed, signal, ended)).toEqual("ran");
  hold.resolve(await completed());
  expect(await second).toEqual("ran");
});

test("Terminal end frees per-Terminal slots without affecting newer slots", async () => {
  const requests = new GeneratorRequests<string>();
  const id = TerminalId.make("term_test");
  const ended = new AbortController();
  const confirmed = Promise.withResolvers<boolean>();
  const signal = new AbortController().signal;

  expect(
    await requests.run(
      id,
      "first",
      async () => ({ retired: false, whenRetired: confirmed.promise }),
      signal,
      ended.signal
    )
  ).toEqual(notRetired);
  ended.abort();

  const nextLifetime = new AbortController();
  const held = Promise.withResolvers<Retirement<string>>();
  const active = requests.run(id, "first", () => held.promise, signal, nextLifetime.signal);
  confirmed.resolve(true);
  await confirmed.promise;

  const second = Promise.withResolvers<Retirement<string>>();
  const other = requests.run(id, "second", () => second.promise, signal, nextLifetime.signal);
  expect(await requests.run(id, "third", completed, signal, nextLifetime.signal)).toEqual(
    new TerminalCompletionError({ message: "Too many generators are running" })
  );
  held.resolve(await completed());
  second.resolve(await completed());
  expect(await active).toEqual("ran");
  expect(await other).toEqual("ran");
});

test("Host capacity counts unconfirmed generators after their Terminals end", async () => {
  const requests = new GeneratorRequests<string>();
  const signal = new AbortController().signal;
  const unconfirmed = Promise.withResolvers<boolean>();
  const confirmed = Promise.withResolvers<boolean>();

  const confirmations = [
    unconfirmed,
    confirmed,
    ...Array.from({ length: 14 }, () => Promise.withResolvers<boolean>()),
  ];

  for (const [index, confirmation] of confirmations.entries()) {
    const id = TerminalId.make(`term_${index}`);
    const ended = new AbortController();

    const retiring = requests.run(
      id,
      "first",
      async () => ({ retired: false, whenRetired: confirmation.promise }),
      signal,
      ended.signal
    );

    if (index % 2 === 0) ended.abort();
    expect(await retiring).toEqual(notRetired);
    ended.abort();
  }

  const id = TerminalId.make("term_fresh");
  const ended = new AbortController().signal;
  const atCapacity = new TerminalCompletionError({ message: "Too many generators are running" });
  expect(await requests.run(id, "first", completed, signal, ended)).toEqual(atCapacity);

  unconfirmed.resolve(false);
  await unconfirmed.promise;
  expect(await requests.run(id, "first", completed, signal, ended)).toEqual(atCapacity);

  confirmed.resolve(true);
  await confirmed.promise;
  const held = Promise.withResolvers<Retirement<string>>();
  const active = requests.run(id, "first", () => held.promise, signal, ended);
  expect(await requests.run(id, "second", completed, signal, ended)).toEqual(atCapacity);
  held.resolve(await completed());
  expect(await active).toEqual("ran");
});

test("a waiting replacement can time out without waiting for or reusing the active slot", async () => {
  const requests = new GeneratorRequests<string>();
  const id = TerminalId.make("term_test");
  const signal = new AbortController().signal;
  const ended = new AbortController().signal;
  const retirement = Promise.withResolvers<Retirement<string>>();
  const active = requests.run(id, "shared", () => retirement.promise, signal, ended);
  const deadline = new AbortController();
  const pending = requests.run(id, "shared", completed, deadline.signal, ended);

  deadline.abort(timedOut());
  expect(await pending).toEqual(timedOut());

  const next = requests.run(id, "shared", completed, signal, ended);
  retirement.resolve(await completed());
  expect(await active).toEqual(
    new TerminalCompletionError({ message: "Generator was interrupted" })
  );
  expect(await next).toEqual("ran");
});
