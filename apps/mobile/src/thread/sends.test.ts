import { expect, test } from "bun:test";
import { Command } from "@polaris/protocol";
import { sessionId } from "./daemon.testing.ts";
import { openOutbox } from "./sends.ts";

const fields = (prompt: string) => ({
  text: prompt,
  attachments: [],
  command: Command.cases.SendTurn.make({ sessionId, prompt, attachments: [] }),
});

test("Send again on a send that can't go again leaves the outbox's order as it was", () => {
  const outbox = openOutbox();
  const first = outbox.add(fields("run the tests"), false);
  outbox.add(fields("then lint"), false);
  outbox.step(first.id, { type: "answered" });

  expect(outbox.again(first.id, false)).toBeNull();
  expect(outbox.view().map((entry) => entry.text)).toEqual(["run the tests", "then lint"]);
});
