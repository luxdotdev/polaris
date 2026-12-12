import { expect, test } from "bun:test";
import { askAnswer, askStart, RefusableView } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { stats as statsOf } from "./fixtures.testing.ts";
import { statsFor, type StatsInput, statsOf as viewOf, statsShown } from "./statsView.ts";

const read: StatsInput = { constellationId: "A", revision: 7, epoch: 1 };

const answer = statsOf();

const stateOf = (reply: "none" | "value" | "error", then: "kept" | "failed") => {
  const asked = statsFor(askStart(read), read);

  const answered =
    reply === "none"
      ? asked
      : askAnswer(
          asked,
          asked.ask,
          reply === "value" ? { ok: true, value: answer } : { ok: false, error: "Refused" }
        );

  return then === "failed" && reply === "value"
    ? askAnswer(answered, answered.ask, { ok: false, error: "Refused" })
    : answered;
};

test("stats show for their own constellation only, and the Host away is never 'Reading'", () => {
  forEveryCombination(
    {
      reply: ["none", "value", "error"],
      then: ["kept", "failed"],
      opened: ["A", "B"],
      revision: [7, 8],
      epoch: [1, 2],
      connection: ["connected", "reconnecting", "offline", "needs-attention"],
    },
    ({ reply, then, opened, revision, epoch, connection }) => {
      const input = { constellationId: opened, revision, epoch };
      const view = viewOf(stateOf(reply, then), input, connection);
      const sameRead = opened === "A" && revision === 7 && epoch === 1;

      expect(statsShown(view) !== null).toBe(opened === "A" && reply === "value");
      expect(RefusableView.$is("Away")(view)).toBe(connection !== "connected");
      expect(RefusableView.$is("Ready")(view)).toBe(
        connection === "connected" &&
          opened === "A" &&
          reply === "value" &&
          (then === "kept" || !sameRead)
      );
      expect(RefusableView.$is("Failed")(view)).toBe(
        connection === "connected" &&
          sameRead &&
          (reply === "error" || (reply === "value" && then === "failed"))
      );
    }
  );
});
