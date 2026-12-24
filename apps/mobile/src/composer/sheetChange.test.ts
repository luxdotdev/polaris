import { afterEach, describe, expect, test } from "bun:test";
import {
  type Capability,
  type Command,
  Model,
  ModelId,
  SessionId,
  TurnId,
} from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { forkCommand, ModelChange } from "./modelSheet.ts";
import {
  listingOf,
  type ModelsAnswer,
  type ModelsAsk,
  runChange,
  sheetChangeOf,
  sheetChanges,
} from "./sheetChange.ts";

const CAPABILITIES: ReadonlyArray<ReadonlyArray<Capability>> = [
  ["session.set-model", "session.fork", "linked-devices.fork"],
  ["session.fork", "linked-devices.fork"],
  // v0.15.0: the Host forks, but refuses a Linked Device's ForkSession.
  ["session.fork"],
  ["session.set-model"],
  [],
];

describe("how a Model pick takes effect", () => {
  test("each change is reached exactly when the Host's answer and the session allow it", () => {
    forEveryCombination(
      {
        listing: ["asking", "failed", "listed"],
        switchesModel: [false, true],
        capabilities: CAPABILITIES,
        turnInFlight: [false, true],
        hasFinishedTurn: [false, true],
      },
      (input) => {
        const tag = sheetChangeOf(input)._tag;
        const listed = input.listing === "listed";
        const switches = input.switchesModel && input.capabilities.includes("session.set-model");
        const forks = input.capabilities.includes("linked-devices.fork") && input.hasFinishedTurn;

        expect(tag === "Unchecked").toBe(!listed);
        expect(tag === "Set").toBe(listed && switches && !input.turnInFlight);
        expect(tag === "Fork").toBe(listed && !switches && forks);
        expect(tag === "Blocked").toBe(listed && (switches ? input.turnInFlight : !forks));
      }
    );
  });

  test("while the Host hasn't answered, the sheet says so rather than that the Harness can't switch", () => {
    const shown = (listing: "asking" | "failed") =>
      sheetChangeOf({
        listing,
        switchesModel: false,
        capabilities: ["session.set-model", "session.fork"],
        turnInFlight: false,
        hasFinishedTurn: true,
      });

    expect(shown("asking")).toEqual(
      ModelChange.Unchecked({ reason: "Checking this harness's models…" })
    );
    expect(shown("failed")).toEqual(
      ModelChange.Unchecked({
        reason: "Couldn't check this harness's models. Reopen to try again.",
      })
    );
  });
});

describe("which ask the Models answer", () => {
  const ASK: ModelsAsk = { hostId: "h-1", harness: "claude", epoch: 3, asks: 0 };

  const OPUS = new Model({
    id: ModelId.make("opus"),
    name: "Opus 5.5",
    description: null,
    efforts: [],
    defaultEffort: null,
    isDefault: true,
  });

  test("an answer shows only for its own ask: another Host, Harness, connection or reopen asks again", () => {
    forEveryCombination(
      {
        listing: ["listed", "failed"],
        hostId: ["h-1", "h-2"],
        harness: ["claude", "codex"],
        epoch: [3, 4],
        asks: [0, 1],
      },
      ({ listing, ...now }) => {
        const answer: ModelsAnswer = { ask: ASK, listing, models: [OPUS], switchesModel: true };
        const { listing: shownListing, models, switchesModel } = listingOf(answer, now);
        const shown = { listing: shownListing, models, switchesModel };

        const same =
          now.hostId === "h-1" && now.harness === "claude" && now.epoch === 3 && now.asks === 0;

        expect(shown).toEqual(
          same
            ? { listing, models: [OPUS], switchesModel: true }
            : { listing: "asking", models: [], switchesModel: false }
        );
      }
    );
  });

  test("before any answer, the sheet is asking", () => {
    expect(listingOf(null, ASK).listing).toBe("asking");
  });
});

describe("a change in flight", () => {
  afterEach(() => sheetChanges.clear());

  const fork = forkCommand({
    sessionId: SessionId.make("s-2"),
    fromSessionId: SessionId.make("s-1"),
    fromTurnId: TurnId.make("t-1"),
    harness: "codex",
    model: null,
    effort: null,
  });

  const deferredHost = () => {
    const sent: Array<Command> = [];
    const answers: Array<(ok: boolean) => void> = [];

    const dispatch = (command: Command) => {
      sent.push(command);

      return new Promise<void>((resolve, reject) => {
        answers.push((ok) => (ok ? resolve() : reject(new Error("refused"))));
      });
    };

    return { sent, answers, dispatch };
  };

  test("a Fork target tapped twice before the Host answers forks once", async () => {
    const host = deferredHost();
    const first = runChange("host/s-1", host.dispatch, fork);
    const second = runChange("host/s-1", host.dispatch, fork);

    expect(host.sent).toHaveLength(1);
    host.answers.forEach((answer) => answer(true));

    expect(await Promise.all([first, second])).toEqual([true, false]);
  });

  test("after the Host answers, the next change goes through", async () => {
    const host = deferredHost();
    const first = runChange("host/s-1", host.dispatch, fork);
    host.answers[0]?.(false);

    expect(await first).toBe(false);
    const retry = runChange("host/s-1", host.dispatch, fork);
    host.answers[1]?.(true);

    expect(await retry).toBe(true);
    expect(host.sent).toHaveLength(2);
  });
});
