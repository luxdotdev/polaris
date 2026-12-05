import { expect, test } from "bun:test";
import { Schema } from "effect";
import { constellationTools } from "./index.ts";
import { FriendlyReview } from "./inputs.ts";
import { fakeCommands, leadBinding, workerBinding } from "../testing.ts";

const invoke = (tools: ReturnType<typeof constellationTools>, name: string, input: Schema.Json) => {
  const tool = tools.find((entry) => entry.name === name);

  if (!tool) throw new Error(`No ${name} tool`);

  return tool.call(
    Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(JSON.stringify(input))
  );
};

const refusal = async (
  binding: typeof leadBinding | typeof workerBinding,
  name: string,
  input: Schema.Json
) => {
  const fake = fakeCommands();
  const result = await invoke(constellationTools(binding, fake.commands), name, input);
  const finding = result.structuredContent?.findings?.[0];

  expect(result.isError).toBe(true);
  expect(fake.calls).toHaveLength(0);
  expect(finding?.code).toBe("E-INPUT");

  return `${finding?.message}\n${finding?.fix}`;
};

const sendBack = { task: "A1", revision: 3 };

const worker = { session: "helper" };

const sendBackAction = (
  fields: Omit<Parameters<typeof FriendlyReview.cases.SendBack.make>[0], "_tag">
) => Schema.encodeSync(FriendlyReview)(FriendlyReview.cases.SendBack.make(fields));

test.each([
  {
    case: "a wrong union tag names the tag path and its values",
    binding: leadBinding,
    tool: "review",
    // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- A tag no case has, to test its refusal.
    input: { ...sendBack, action: { _tag: "Reject", reason: "x" } },
    says: ["action._tag got a string of 6 characters", '"Accept", "SendBack", "Stop", "HandUp"'],
  },
  {
    case: "a wrong type deep in a placement names its path and type",
    binding: leadBinding,
    tool: "review",
    // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- A malformed placement, to test its refusal.
    input: { ...sendBack, action: { _tag: "SendBack", reason: "x", worker: { host: 4 } } },
    says: ["action.worker.host got a number", "a string with a length of at least 1"],
  },
  {
    case: "a missing field names the field and its shape",
    binding: leadBinding,
    tool: "review",
    // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- An Accept without receipts, to test its refusal.
    input: { ...sendBack, action: { _tag: "Accept", mergedHead: "abc" } },
    says: ["action.receipts is missing", "an array"],
  },
  {
    case: "an array item names its index",
    binding: workerBinding,
    tool: "block",
    input: { on: [""], reason: "Wait" },
    says: ["on[0]", "a string with a length of at least 1"],
  },
  {
    case: "an unknown field names the fields it may be",
    binding: workerBinding,
    tool: "progress",
    input: { note: "forged", role: "lead" },
    says: ["role is not a field here", "the fields here are note"],
  },
  {
    case: "a malformed requestId is refused at requestId",
    binding: workerBinding,
    tool: "progress",
    input: { note: "x", requestId: 7 },
    says: ["requestId got a number"],
  },
])("E-INPUT: $case", async ({ binding, tool, input, says }) => {
  const text = await refusal(binding, tool, input);

  for (const phrase of says) expect(text).toContain(phrase);
});

test("a send-back takes feedback as its reason", async () => {
  const fake = fakeCommands();
  const tools = constellationTools(leadBinding, fake.commands);

  const result = await invoke(tools, "review", {
    ...sendBack,
    action: sendBackAction({ feedback: "Add the cleanup test", worker }),
  });

  expect(result.isError).not.toBe(true);
  expect(fake.calls[0]?.command).toMatchObject({
    action: { reason: "Add the cleanup test" },
  });
});

test.each([
  { case: "without reason or feedback", extra: {}, says: "action.reason is missing" },
  {
    case: "with a reason and a different feedback",
    extra: { reason: "One", feedback: "Two" },
    says: "action.reason and action.feedback differ",
  },
])("a send-back $case is refused", async ({ extra, says }) => {
  const text = await refusal(leadBinding, "review", {
    ...sendBack,
    action: sendBackAction({ worker, ...extra }),
  });

  expect(text).toContain(says);
});
