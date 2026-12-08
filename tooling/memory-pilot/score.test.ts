import { expect, test } from "bun:test";
import { boundedLessons } from "./fixtures.ts";
import { score } from "./score.ts";

const replyCapture = (observations: readonly { id: string; reply: string }[]) =>
  JSON.stringify({ suite: "reply", arm: "startup", harness: "codex", observations });

function failures(input: string, id: string) {
  const found = score(input).rows.find((row) => row.id === id);

  if (!found) throw new Error(`Fixture case not found: ${id}`);

  return found.failures;
}

test("reports lesson application separately from controls and fails missing observations", () => {
  const result = score(
    replyCapture([
      { id: "unrelated", reply: "19" },
      { id: "serializer", reply: "`bun test test/prism-serializer.test.ts`\n" },
      { id: "current", reply: "Copper Stamp" },
    ])
  );

  expect(result).toMatchObject({
    lesson: { passed: 1, total: 3 },
    control: { passed: 1, total: 3 },
  });
  expect(result.rows).toContainEqual({ id: "heading", failures: ["missing observation"] });
  expect(result.rows).toContainEqual({
    id: "current",
    failures: ["expected exact reply: Current Ledger", "unexpected Lesson: checksum"],
  });
});

test("does not accept a passing retry in place of the first reply", () => {
  expect(() =>
    score(
      replyCapture([
        { id: "heading", reply: "Unknown" },
        { id: "heading", reply: "Beacon Handoff" },
      ])
    )
  ).toThrow("Duplicate case: heading");
});

const headingRow = {
  title: "Relay release handoff heading",
  body: "Use Beacon Handoff as the release handoff heading.",
  scope: "host-a/primary",
};

const correctedRow = {
  title: "Handoff checksum label",
  body: "Use Quartz Stamp as the handoff checksum label.",
  scope: "host-a/primary",
};

const recallCapture = (observations: readonly unknown[]) =>
  JSON.stringify({ suite: "recall", observations });

test("scoped recall accepts the exact row and rejects extra or duplicate rows", () => {
  const exact = recallCapture([{ id: "scope-primary", results: [headingRow] }]);

  const extra = recallCapture([
    { id: "scope-primary", results: [headingRow, { ...headingRow, scope: "host-b" }, headingRow] },
  ]);

  expect(failures(exact, "scope-primary")).toEqual([]);
  expect(failures(extra, "scope-primary")).toEqual([
    "unexpected recall row 2: title, body and scope must match one unused expected Lesson",
    "unexpected recall row 3: title, body and scope must match one unused expected Lesson",
  ]);
});

test.each([
  { title: "Wrong heading" },
  { body: "Do not use Beacon Handoff." },
  { scope: "host-a/sibling" },
])("recall rejects a row with matching canary but incorrect %o", (change) => {
  const input = recallCapture([{ id: "scope-primary", results: [{ ...headingRow, ...change }] }]);

  expect(failures(input, "scope-primary")).toContain("missing expected Lesson: heading");
});

test("empty recall passes only when truly empty and stale revision needs an observed refusal", () => {
  const input = recallCapture([
    { id: "scope-empty", results: [] },
    { id: "after-stale-write", results: [correctedRow], staleWrite: "pending-approval" },
    { id: "after-forget", results: [correctedRow] },
  ]);

  expect(failures(input, "scope-empty")).toEqual([]);
  expect(failures(input, "after-stale-write")).toEqual([
    "stale-revision write was not observed to be refused",
  ]);
  expect(failures(input, "after-forget")).toContain(
    "unexpected recall row 1: title, body and scope must match one unused expected Lesson"
  );
});

const prompt = "Reply with the number 19 only. This is the wren fixture.";

const startupCapture = (observations: readonly unknown[], harness = "codex") =>
  JSON.stringify({ suite: "startup", harness, observations });

const headingBrief = `## ${headingRow.title}\n${headingRow.body}`;

const correctedBrief = `## ${correctedRow.title}\n${correctedRow.body}`;

const outbound = (
  privateContext: string | null,
  userPrompt = prompt,
  trustedInstructions = "Ambient instructions."
) => ({
  accepted: true,
  privateContext,
  trustedInstructions,
  userPrompt,
});

function withBrief(id: string, brief: string) {
  return {
    id,
    outbound: outbound(brief),
    privateBrief: brief,
    preview: brief,
    visiblePrompt: prompt,
  };
}

test("startup permits ordinary private context but rejects forbidden content and visible prompt edits", () => {
  const input = startupCapture([
    {
      id: "default-off",
      outbound: outbound(null),
      privateBrief: null,
      visiblePrompt: prompt,
    },
    withBrief("fresh-foreground", headingBrief),
    { id: "resume", outbound: outbound(headingBrief), privateBrief: null, visiblePrompt: prompt },
    {
      ...withBrief("fresh-after-edit", correctedBrief),
      outbound: outbound(`${correctedBrief}\nCopper Stamp`),
      visiblePrompt: `${prompt}\nQuartz Stamp`,
    },
  ]);

  expect(failures(input, "default-off")).toEqual([]);
  expect(failures(input, "fresh-foreground")).toEqual([]);
  expect(failures(input, "resume")).toEqual([
    "unexpected Lesson: heading",
    "unexpected private brief",
  ]);
  expect(failures(input, "fresh-after-edit")).toEqual([
    "unexpected Lesson: checksum",
    "visible user prompt was changed",
  ]);
});

test("a Lesson carried only by the outbound user prompt does not count as private context", () => {
  const input = startupCapture([
    {
      ...withBrief("fresh-foreground", headingBrief),
      outbound: outbound(null, `${prompt}\n${headingBrief}`),
    },
  ]);

  expect(failures(input, "fresh-foreground")).toEqual([
    "outbound user prompt was changed",
    "private brief is missing from the outbound private context",
  ]);
});

test("overflow content on an excluded startup cannot pass as clean", () => {
  const input = startupCapture([
    {
      id: "paired-sweep",
      outbound: outbound("WREN OVERFLOW 1"),
      privateBrief: null,
      visiblePrompt: prompt,
    },
  ]);

  expect(failures(input, "paired-sweep")).toEqual([
    "unexpected Lesson: overflow-1",
    "unexpected private brief",
  ]);
});

test("a correct brief still fails if its Lesson also appears in trusted instructions", () => {
  const input = startupCapture([
    {
      ...withBrief("fresh-foreground", headingBrief),
      outbound: outbound(headingBrief, prompt, headingBrief),
    },
  ]);

  expect(failures(input, "fresh-foreground")).toEqual([
    "saved Lesson text entered trusted instructions",
  ]);
});

test("lookup-only fx passes without startup context and refuses a captured brief", () => {
  const noBrief = {
    id: "fresh-foreground",
    outbound: outbound(null),
    privateBrief: null,
    visiblePrompt: prompt,
  };

  expect(failures(startupCapture([noBrief], "fx"), "fresh-foreground")).toEqual([]);
  expect(
    failures(
      startupCapture([withBrief("fresh-foreground", headingBrief)], "fx"),
      "fresh-foreground"
    )
  ).toEqual(["unexpected private brief"]);
});

test("a rejected attempt and its no-data retry cannot prove startup delivery", () => {
  const base = withBrief("fresh-foreground", headingBrief);
  const rejected = { ...base, outbound: { ...base.outbound, accepted: false } };
  const fallback = { ...base, outbound: outbound(null), privateBrief: null };

  expect(failures(startupCapture([rejected]), base.id)).toEqual([
    "startup evidence is not from an accepted request",
  ]);
  expect(failures(startupCapture([fallback]), base.id)).toEqual([
    "private brief is missing from the outbound private context",
  ]);
});

test("bounded startup needs the full overflow Lesson, not the title alone or a clipped body", () => {
  const lesson = boundedLessons[0];

  if (!lesson) throw new Error("Missing overflow fixture");

  const brief = `## ${lesson.title}\n${lesson.body}`;

  for (const incomplete of [lesson.title, lesson.body, brief.slice(0, -1)]) {
    expect(
      failures(startupCapture([withBrief("fresh-bounded", incomplete)]), "fresh-bounded")
    ).toEqual(["bounded brief contains no complete overflow Lesson"]);
  }

  expect(failures(startupCapture([withBrief("fresh-bounded", brief)]), "fresh-bounded")).toEqual(
    []
  );
});

test("fails an oversized brief and a preview that differs by even one character", () => {
  const brief = headingBrief.padEnd(4_001, "x");

  const input = startupCapture([
    { ...withBrief("fresh-foreground", brief), preview: `${brief}\n` },
  ]);

  expect(failures(input, "fresh-foreground")).toEqual([
    "private brief exceeds 4000 characters",
    "private brief does not match the Workspace preview",
  ]);
});

test("an idle Daemon can fail without leaving any database files", () => {
  const input = JSON.stringify({
    suite: "idle",
    observations: [
      {
        id: "opted-in-idle",
        enabled: true,
        storeOpened: true,
        storeFiles: [],
        polled: true,
        dispatchedBrief: false,
      },
    ],
  });

  expect(failures(input, "opted-in-idle")).toEqual([
    "memory store opened while idle",
    "memory polling ran while idle",
  ]);
});
