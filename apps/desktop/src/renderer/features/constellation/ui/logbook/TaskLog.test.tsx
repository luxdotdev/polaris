import "../../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Predicate } from "effect";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { plainFacts } from "../../model/facts.ts";
import { emptyLog, type EntryData, type LogbookLog, mergePage } from "../../model/logbook.ts";
import { fixturePage, resetLogbook } from "../../preview/logbook.ts";
import { TaskLog } from "./TaskLog.tsx";

const VIEW = 640;

const ROW = 26;

/** The spacer holding the rows says how tall the whole log is. */
const logHeight = (el: HTMLElement) =>
  Number.parseFloat(el.querySelector<HTMLElement>("[style*=height]")?.style.height ?? "0");

const keys = ["offsetWidth", "offsetHeight", "clientHeight", "scrollHeight"] as const;

const saved = keys.map(
  (key) => [key, Object.getOwnPropertyDescriptor(HTMLElement.prototype, key)] as const
);

// happy-dom has no layout: every row is one line tall, in a 640px pane.
beforeAll(() => {
  const size = (key: string, get: (this: HTMLElement) => number) =>
    Object.defineProperty(HTMLElement.prototype, key, { configurable: true, get });

  size("offsetWidth", () => 720);
  size("clientHeight", () => VIEW);
  size("offsetHeight", function () {
    return this.dataset["index"] === undefined ? VIEW : ROW;
  });
  size("scrollHeight", function () {
    return Math.max(VIEW, logHeight(this));
  });
});

afterAll(() => {
  for (const [key, descriptor] of saved)
    if (descriptor === undefined) Reflect.deleteProperty(HTMLElement.prototype, key);
    else Object.defineProperty(HTMLElement.prototype, key, descriptor);
});

afterEach(cleanup);

const facts = plainFacts({});

/** B5's Logbook with each of its three Attempts given `count` more progress notes. */
const long = (count: number): LogbookLog => {
  resetLogbook();
  const log = mergePage(emptyLog, fixturePage("B5"));
  const template = log.entries.find(Predicate.isTagged("Progress"));

  if (template === undefined) throw new Error("the fixture has progress on B5");

  const more = log.attempts.flatMap((attempt, a) =>
    Array.from({ length: count }, (_, n): EntryData => ({
      ...template,
      id: `more-${a + 1}-${n}`,
      attemptId: attempt.attemptId,
      attempt: attempt.number,
      text: `Attempt ${a + 1}, note ${n}`,
    }))
  );

  return { ...log, entries: [...more, ...log.entries] };
};

const mounted = () => screen.getAllByTestId("logbook-entry");

const boundaries = () => screen.getAllByTestId("logbook-boundary").map((b) => b.dataset["attempt"]);

test("a Task's log of 6,000 entries mounts only those in view, and every Attempt's boundary", () => {
  render(<TaskLog taskId="B5" log={long(2000)} facts={facts} />);
  // happy-dom doesn't fire `scroll` when the log scrolls itself, so this does.
  fireEvent.scroll(screen.getByTestId("logbook-entries"));

  expect(mounted().length).toBeGreaterThan(10);
  expect(mounted().length).toBeLessThan(80);
  expect(boundaries()).toEqual(["1", "2", "3"]);
});

test("it opens at its newest entry and follows new ones until the reader scrolls up", () => {
  const log = long(300);
  const { rerender } = render(<TaskLog taskId="B5" log={log} facts={facts} />);
  const list = screen.getByTestId("logbook-entries");
  const newest = log.entries.at(-1)!;
  const atEnd = () => list.scrollHeight - list.scrollTop - VIEW;

  expect(atEnd()).toBeLessThan(24);

  const land = (from: LogbookLog, text: string): LogbookLog => ({
    ...from,
    entries: [...from.entries, { ...newest, id: text, text }],
  });

  const second = land(log, "One more note.");

  rerender(<TaskLog taskId="B5" log={second} facts={facts} />);
  expect(atEnd()).toBeLessThan(24);

  act(() => {
    list.scrollTop = 200;
    fireEvent.scroll(list);
  });
  rerender(<TaskLog taskId="B5" log={land(second, "And another.")} facts={facts} />);
  expect(atEnd()).toBeGreaterThan(1000);
  expect(screen.queryByText("And another.")).toBeNull();
});

test("Show N entries opens an earlier Attempt in place, from its first entry", () => {
  render(<TaskLog taskId="B5" log={long(300)} facts={facts} />);
  const list = screen.getByTestId("logbook-entries");

  expect(screen.queryByText("Attempt 1, note 0")).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: /^Show 30\d entries$/ })[0]!);
  fireEvent.scroll(list);

  expect(screen.getByText("Attempt 1, note 0")).not.toBeNull();
  expect(screen.queryByText("Attempt 1, note 299")).toBeNull();
  expect(screen.getAllByRole("button", { name: /^Show/ })).toHaveLength(1);
});
