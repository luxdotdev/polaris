/** A command row's mark and label (11-7): one view, so the mark never contradicts the label. */
import "../../../test/dom.testing.ts";
import { cleanup, render, screen } from "@testing-library/react";
import { forEveryCombination } from "@polaris/view-state/testing";
import { afterEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import type { ItemView } from "../model/items.ts";
import { Command } from "./command.tsx";
import { commandLabel, commandLineOf } from "./commandLine.ts";

afterEach(cleanup);

type CommandView = Extract<ItemView, { kind: "command" }>;

let ids = 0;

const command = (patch: Partial<CommandView>): CommandView => {
  ids += 1;

  return {
    kind: "command",
    id: `cmd-${ids}`,
    live: false,
    command: "bun test",
    output: "1 pass",
    exitCode: null,
    status: "completed",
    ...patch,
  };
};

const shown = (item: CommandView) => {
  render(<Command item={item} hue="codex" />);
  const row = screen.getByTestId("command");

  return {
    label: () => row.querySelector(".tabular:last-of-type")?.textContent,
    live: () => row.querySelector("canvas") !== null,
    failed: () => row.querySelector(".text-failed") !== null,
    check: () => row.querySelector("svg.text-text-subtle") !== null,
  };
};

test("a command still running after its item completed keeps the live mark beside 'running'", () => {
  const row = shown(command({ status: "running", live: false }));

  expect(row.label()).toBe("running");
  expect(row.check()).toBe(false);
});

test("a declined command reads 'declined' with neither the success check nor the failed mark", () => {
  const row = shown(command({ status: "declined", output: "" }));

  expect(row.label()).toBe("declined");
  expect(row.check()).toBe(false);
  expect(row.failed()).toBe(false);
});

test("a command that exited non-zero before its item completed reads as failed, not running", () => {
  const row = shown(command({ status: "running", live: true, exitCode: 2 }));

  expect(row.label()).toBe("exit 2");
  expect(row.failed()).toBe(true);
  expect(row.live()).toBe(false);
});

test("a command that failed after moving to the background says how it exited", () => {
  const row = shown(command({ inBackground: true, exitCode: 1, status: "failed" }));

  expect(row.label()).toBe("exit 1");
  expect(row.failed()).toBe(true);
});

test("each line shows exactly when its item says so, and an exit code means it ended", () => {
  forEveryCombination(
    {
      live: [false, true],
      status: ["running", "completed", "failed", "declined"],
      exitCode: [null, 0, 2],
      inBackground: [false, true],
    },
    (input) => {
      const line = commandLineOf(input);
      const declined = input.status === "declined";
      const failed = !declined && (input.status === "failed" || (input.exitCode ?? 0) !== 0);

      const running =
        !declined &&
        !failed &&
        input.exitCode === null &&
        (input.live || input.status === "running");

      expect(Predicate.isTagged(line, "Declined")).toBe(declined);
      expect(Predicate.isTagged(line, "Failed")).toBe(failed);
      expect(Predicate.isTagged(line, "Running")).toBe(running);
      expect(Predicate.isTagged(line, "InBackground")).toBe(
        input.inBackground && input.exitCode === null && !declined && !failed && !running
      );

      // The label names the exit code whenever there is one and the command didn't run on.
      if (input.exitCode !== null && !declined)
        expect(commandLabel(line)).toBe(`exit ${input.exitCode}`);
    }
  );
});
