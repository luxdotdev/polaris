import { forEveryCombination } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import type { CommandInstallView } from "../../../shared/commandInstall.ts";
import type { CommandInstallState } from "./store.ts";
import {
  CommandCard,
  commandCardOf,
  CommandPalette,
  commandPaletteOf,
  CommandSetup,
  commandSetupOf,
} from "./view.ts";

const DOMAINS = {
  read: [false, true],
  supported: [true, false],
  available: [true, false],
  dismissed: [false, true],
  /** The link at the chosen location; `none` when the view lists no link there. */
  link: ["none", "absent", "installed", "conflict"] as const,
  onPath: [true, false],
  problem: [null, "Couldn't change the command installation"],
  offerProblem: [null, "Couldn't dismiss the command offer"],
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

  return {
    view: input.read ? view : null,
    problem: input.problem,
    offerProblem: input.offerProblem,
    busy: input.busy,
  };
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

describe("commandCardOf's Ready button (01-5)", () => {
  test("Install or Uninstall runs exactly when idle, the link is there and not another command's, and a Daemon can install", () => {
    forEveryCombination(DOMAINS, (input) => {
      const card = commandCardOf(stateOf(input), "user");

      if (!CommandCard.$is("Ready")(card)) return;
      const installed = input.link === "installed";

      expect(card.installed).toBe(installed);
      expect(card.canChange).toBe(
        !input.busy &&
          input.link !== "none" &&
          input.link !== "conflict" &&
          (installed || input.available)
      );
      expect(card.problem).toBe(input.problem);
    });
  });
});

describe("commandSetupOf (01-5)", () => {
  test("the row shows only its own install or dismiss failure, never one from Settings", () => {
    forEveryCombination(DOMAINS, (input) => {
      const setup = commandSetupOf(stateOf(input));

      if (!CommandSetup.$is("Offer")(setup)) return;

      expect(setup.problem).toBe(input.offerProblem);
      expect(setup.busy).toBe(input.busy);
    });
  });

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

describe("commandPaletteOf (01-5)", () => {
  test("commands exactly on a read, supported machine; enabled exactly when idle; Uninstall per installed link", () => {
    forEveryCombination(DOMAINS, (input) => {
      const palette = commandPaletteOf(stateOf(input));

      expect(CommandPalette.$is("Commands")(palette)).toBe(input.read && input.supported);

      if (!CommandPalette.$is("Commands")(palette)) return;

      expect(palette.enabled).toBe(!input.busy);
      expect(palette.uninstall.length).toBe(input.link === "installed" ? 1 : 0);
      expect(palette.choices.map((choice) => choice.disabled)).toEqual(
        input.link === "none" ? [] : [!input.available || input.link !== "absent"]
      );
    });
  });
});
