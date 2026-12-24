import { expect, test } from "bun:test";
import { LessonId, LessonRevision } from "@polaris/protocol";
import { Result, Schema } from "effect";
import { decodeToolInput, inputDecodeOptions } from "../inputIssues.ts";
import { memoryCatalog } from "./memoryCatalog.ts";
import { jsonSchema } from "./shared.ts";

const recall = Schema.decodeUnknownSync(memoryCatalog.recall.input);

const remember = Schema.decodeUnknownSync(memoryCatalog.remember.input);

const content = {
  title: "Use the pinned tooling",
  body: "Check the lockfile before updating dependencies.",
};

test("recall lists by default and cannot mix opening with search or exceed its bounds", () => {
  expect(recall({}, inputDecodeOptions)).toEqual({});
  expect(recall({ id: "L-1" }, inputDecodeOptions)).toEqual({ id: LessonId.make("L-1") });
  expect(() => recall({ id: "L-1", limit: 1 }, inputDecodeOptions)).toThrow();
  expect(() => recall({ query: "x".repeat(257) }, inputDecodeOptions)).toThrow();
  expect(() => recall({ limit: 21 }, inputDecodeOptions)).toThrow();
});

test("recall advertises its durable privacy side effect, not a read-only call", () => {
  expect(memoryCatalog.recall.annotations).toMatchObject({
    readOnlyHint: false,
    openWorldHint: false,
  });
});

test("remember accepts new lesson content or a revision-checked edit, not a scope change", () => {
  const edit = { ...content, id: "L-4", expectedRevision: 3 };

  expect(remember(content, inputDecodeOptions)).toEqual(content);
  expect(remember(edit, inputDecodeOptions)).toEqual({
    ...content,
    id: LessonId.make("L-4"),
    expectedRevision: LessonRevision.make(3),
  });
  expect(() => remember({ ...content, id: "L-4" }, inputDecodeOptions)).toThrow();
  expect(() => remember({ ...content, expectedRevision: 3 }, inputDecodeOptions)).toThrow();
  expect(() => remember({ ...edit, scope: "host" }, inputDecodeOptions)).toThrow();
});

test.each([
  { actor: "user" },
  { approved: true },
  { sourceTurn: { sessionId: "someone-else", turnId: "earlier-turn" } },
  { hostId: "other-host" },
  { workspaceId: "other-workspace" },
])("remember refuses caller-supplied authority or provenance: %o", (extra) => {
  expect(() => remember({ ...content, ...extra }, inputDecodeOptions)).toThrow();
});

test.each(Object.values(memoryCatalog))("$name advertises a closed, flat SDK input", (tool) => {
  expect(jsonSchema(tool.input)).toMatchObject({ type: "object", additionalProperties: false });
});

test("V-61: remember says why it refuses hidden characters, without repeating them", () => {
  const input = { ...content, body: "Check the\u202E lockfile." };
  const refused = decodeToolInput("remember", memoryCatalog.remember.input, input);
  const { message, fix } = Result.getOrThrow(Result.flip(refused));

  expect(message).toStartWith("Invalid input for remember: body got a string of 20 characters");
  expect(message).toInclude("without hidden or direction-changing characters");
  expect(fix).toInclude("without hidden or direction-changing characters");
  expect(message + fix).not.toMatch(/\u202E|lockfile/u);
});
