import { afterEach, describe, expect, test } from "bun:test";
import { type Command, SessionId, TurnId } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { forkCommand } from "./modelSheet.ts";
import { runChange, sheetChangeOf, sheetChanges } from "./sheetChange.ts";

describe("how a Model pick takes effect", () => {
  test("it forks only once the Host has said this Harness can't switch", () => {
    forEveryCombination(
      {
        listing: ["asking", "failed", "listed"],
        switchesModel: [false, true],
        capabilities: [["session.set-model", "session.fork"], ["session.fork"], []],
        turnInFlight: [false, true],
        hasFinishedTurn: [false, true],
      },
      (input) => {
        const change = sheetChangeOf(input);

        if (change.kind === "fork") expect(input.listing).toBe("listed");

        if (change.kind === "set")
          expect([input.listing, input.switchesModel]).toEqual(["listed", true]);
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

    expect(shown("asking")).toEqual({ kind: "blocked", reason: "Checking this harness's models…" });
    expect(shown("failed")).toEqual({
      kind: "blocked",
      reason: "Couldn't check this harness's models. Reopen to try again.",
    });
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
