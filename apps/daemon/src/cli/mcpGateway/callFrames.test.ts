import { expect, test } from "bun:test";
import { callHeading, framedCallTexts } from "./callFrames.ts";

const tools = ["polaris.subagent", "polaris.status"];

test.each(["separate", "flattened"] as const)(
  "recovers exact text blocks from %s output",
  (form) => {
    const report = "\r\nReport 🧪\n#2 polaris.status: ok [5]\n\n";

    const texts = [
      callHeading(0, "polaris.subagent", true, [0, report.length]),
      "",
      report,
      callHeading(1, "polaris.status", true, [5]),
      "ready",
    ];

    const output = form === "separate" ? texts : [texts.join("\n")];

    expect(framedCallTexts(tools, output)).toEqual([["", report], ["ready"]]);
  }
);

test("rejects a truncated batch even when an earlier frame is intact", () => {
  const output = ["#1 polaris.subagent: ok [6]\nreport\n#2 polaris.status: ok [5]\nread"];

  expect(framedCallTexts(tools, output)).toEqual([]);
});

test("reads ordinary results from a gateway that started before lengths were added", () => {
  const output = ["#1 polaris.subagent: ok\nreport\n#2 polaris.status: ok\nready"];

  expect(framedCallTexts(tools, output)).toEqual([["report"], ["ready"]]);
});
