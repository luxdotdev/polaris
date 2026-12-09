import { expect, test } from "bun:test";
import { MessageTarget } from "@polaris/protocol";
import { apply, C, CID, dispatched } from "../../engine/constellation.testing.ts";
import { digestPrompt } from "./format.ts";

test("the Lead digest names the Lead as the recipient of a message sent to it", () => {
  const record = apply(
    dispatched(),
    C.Message.make({
      constellationId: CID,
      target: MessageTarget.cases.Lead.make({}),
      text: "Keep the old import path",
    })
  );

  expect(digestPrompt(record)).toContain("You told the Lead: Keep the old import path");
});
