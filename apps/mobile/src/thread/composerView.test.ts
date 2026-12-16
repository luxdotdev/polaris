import { describe, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import { composerViewOf, SendButtonView } from "./composerView.ts";

const DOMAINS = {
  mode: ["send", "steer", "queue", "answer", "blocked"],
  working: [false, true],
  text: ["empty", "filled"],
  attaching: [false, true],
  canSend: [false, true],
  away: [false, true],
} as const;

const isStop = SendButtonView.$is("Stop");

describe("the thread composer, by mode, Turn, text and Host", () => {
  test("while a Turn works, Stop is on the button or one cleared field away (20-4)", () => {
    forEveryCombination(DOMAINS, (input) => {
      const view = composerViewOf(input);

      if (input.working) expect(isStop(view.button) || view.editable).toBe(true);
    });
  });

  test("Stop shows only while a Turn works, and is off exactly while the Host is away", () => {
    forEveryCombination(DOMAINS, (input) => {
      const { button } = composerViewOf(input);

      if (isStop(button)) {
        expect(input.working).toBe(true);
        expect(button.disabled).toBe(input.away);
      }
    });
  });

  test("Send is on only with text, staging done, somewhere to send, and an open composer", () => {
    forEveryCombination(DOMAINS, (input) => {
      const view = composerViewOf(input);

      const sendable =
        input.text === "filled" && !input.attaching && input.canSend && input.mode !== "blocked";

      SendButtonView.$match(view.button, {
        Stop: () => undefined,
        Send: ({ disabled }) => expect(disabled).toBe(!sendable),
      });
      expect(view.queue).toBe(input.mode === "steer" && sendable);
    });
  });

  test("a steer typed before the Turn asked for a permission leaves Stop reachable", () => {
    const view = composerViewOf({
      mode: "blocked",
      working: true,
      text: "filled",
      attaching: false,
      canSend: true,
      away: false,
    });

    expect(view.button).toEqual(SendButtonView.Stop({ disabled: false }));
  });
});
