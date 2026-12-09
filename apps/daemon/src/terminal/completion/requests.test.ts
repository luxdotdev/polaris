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
    signal
  );

  await started.promise;
  const replacement = requests.run(id, "first", completed, signal);
  retire.resolve({ retired: false, whenRetired: drained.promise });
  expect(await active).toEqual(notRetired);
  expect(await replacement).toEqual(notRetired);
  expect(await requests.run(id, "first", completed, signal)).toEqual(notRetired);

  const hold = Promise.withResolvers<Retirement<string>>();
  const second = requests.run(id, "second", () => hold.promise, signal);
  expect(await requests.run(id, "third", completed, signal)).toEqual(
    new TerminalCompletionError({ message: "Too many generators are running" })
  );

  drained.resolve(true);
  await drained.promise;
  expect(await requests.run(id, "first", completed, signal)).toEqual("ran");
  hold.resolve(await completed());
  expect(await second).toEqual("ran");
});

test("a waiting replacement can time out without waiting for or reusing the active slot", async () => {
  const requests = new GeneratorRequests<string>();
  const id = TerminalId.make("term_test");
  const signal = new AbortController().signal;
  const retirement = Promise.withResolvers<Retirement<string>>();
  const active = requests.run(id, "shared", () => retirement.promise, signal);
  const deadline = new AbortController();
  const pending = requests.run(id, "shared", completed, deadline.signal);

  deadline.abort(timedOut());
  expect(await pending).toEqual(timedOut());

  const next = requests.run(id, "shared", completed, signal);
  retirement.resolve(await completed());
  expect(await active).toEqual(
    new TerminalCompletionError({ message: "Generator was interrupted" })
  );
  expect(await next).toEqual("ran");
});
