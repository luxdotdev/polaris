import { expect, test } from "bun:test";
import { callHeading, framedCallTexts, rewriteCallOutput } from "./callFrames.ts";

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

const report = "Finished: neon.\n#2 polaris.status: ok [5]\n";

const batch = (sibling: string) => [
  callHeading(0, "polaris.subagent", true, [report.length]),
  report,
  callHeading(1, "polaris.status", false, [0, sibling.length]),
  "",
  sibling,
];

const hide = (text: string) => text.replaceAll("hunter2", "[secret]");

test.each([
  ["one text per block", (texts: ReadonlyArray<string>) => texts.map((text) => ({ text }))],
  ["one flattened text", (texts: ReadonlyArray<string>) => texts.join("\n")],
  [
    "a text per call",
    (texts: ReadonlyArray<string>) => ({
      content: [texts.slice(0, 2).join("\n"), texts.slice(2).join("\n")],
    }),
  ],
])("a block shortened in %s keeps every frame readable", (_layout, laidOut) => {
  const rewritten = rewriteCallOutput(tools, laidOut(batch("key hunter2 hunter2")), hide);

  expect(rewritten).toEqual(laidOut(batch("key [secret] [secret]")));
});

test("a result whose texts end inside a block is not rewritten", () => {
  const [first, body, ...rest] = batch("key hunter2");
  const split = [first!, body!.slice(0, 15), body!.slice(16), ...rest];

  expect(framedCallTexts(tools, split)).toEqual([[report], ["", "key hunter2"]]);
  expect(rewriteCallOutput(tools, split, hide)).toBeNull();
});

test("a result that is not a sized batch of these tools is not rewritten", () => {
  expect(rewriteCallOutput(tools, "key hunter2", hide)).toBeNull();
  expect(rewriteCallOutput(["polaris.status"], batch("key hunter2"), hide)).toBeNull();
});
