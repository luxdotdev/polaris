import { forEveryCombination } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import type { CommandInstallView } from "../../../shared/commandInstall.ts";
import type { CommandInstallState } from "./store.ts";
import { CommandCard, commandCardOf, CommandSetup, commandSetupOf } from "./view.ts";

const DOMAINS = {
  read: [false, true],
  supported: [true, false],
  available: [true, false],
  dismissed: [false, true],
  /** The link at the chosen location; `none` when the view lists no link there. */
  link: ["none", "absent", "installed", "conflict"] as const,
  onPath: [true, false],
  problem: [null, "Couldn't change the command installation"],
  busy: [false, true],
};

type Input = {
  readonly [K in keyof typeof DOMAINS]: (typeof DOMAINS)[K][number];
};

const stateOf = (input: Input): CommandInstallState => {
  const view: CommandInstallView = {
    supported: input.supported,
    available: input.available,
    dismissed: input.dismissed,
    links:
      input.link === "none"
        ? []
        : [{ location: "user", path: "/fixture/polaris", state: input.link, onPath: input.onPath }],
  };

  return { view: input.read ? view : null, problem: input.problem, busy: input.busy };
};

describe("commandCardOf (01-5)", () => {
  test("Reading and the read failure are shown exactly before the first view, never together", () => {
    forEveryCombination(DOMAINS, (input) => {
      const tag = commandCardOf(stateOf(input), "user")._tag;

      expect(tag === "Reading").toBe(!input.read && input.problem === null);
      expect(tag === "ReadFailed").toBe(!input.read && input.problem !== null);
      expect(tag === "Unsupported").toBe(input.read && !input.supported);
    });
  });

  test("PATH instructions exactly for an installed command off PATH; the daemon line only when nothing is installed", () => {
    forEveryCombination(DOMAINS, (input) => {
      const card = commandCardOf(stateOf(input), "user");

      if (!CommandCard.$is("Ready")(card)) return;
      const installed = input.link === "installed";

      expect(card.guidance === "add-to-path").toBe(installed && !input.onPath);
      expect(card.guidance === "open-shell").toBe(installed && input.onPath);
      expect(card.guidance === "needs-daemon").toBe(!installed && !input.available);
    });
  });
});

describe("commandSetupOf (01-5)", () => {
  test("offered exactly on a supported machine with the daemon, not dismissed, nothing installed", () => {
    forEveryCombination(DOMAINS, (input) => {
      const offered = CommandSetup.$is("Offer")(commandSetupOf(stateOf(input)));

      expect(offered).toBe(
        input.read &&
          input.supported &&
          input.available &&
          !input.dismissed &&
          input.link !== "installed"
      );
    });
  });
});
