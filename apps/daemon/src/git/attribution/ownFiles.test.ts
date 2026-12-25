import { expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { type Left, ownFilesOnly } from "./ownFiles.ts";
import { type Claim, Verdict, verdicts, type Writer } from "./verdicts.ts";

const command = (...added: ReadonlyArray<string>): Claim => ({
  how: "command",
  edits: [{ removed: [], added }],
});

const named: Claim = { how: "command", edits: null };

const writer = (
  claims: Record<string, Claim>,
  unlistedAfter: ReadonlyArray<string> = []
): Writer => ({
  claims: new Map(Object.entries(claims).map(([path, claim]) => [path, [claim]])),
  unlistedAfter,
  unseen: [],
  unsettledFrom: Infinity,
});

/** The files a Teammate still reads, of those left, each a new file holding one line, `text`. */
const read = (mine: Writer, theirs: Writer, files: Record<string, string>) => {
  const left: Left = new Map(Object.keys(files).map((path) => [path, { status: "added" }]));
  const evidence = { mine, others: new Map([[SessionId.make("s-other"), theirs]]) };

  const diffs = new Map(
    Object.entries(files).map(([path, text]) => [
      path,
      [{ removed: [], added: [text], oldStart: 0, oldLines: 0, newStart: 1, newLines: 1 }],
    ])
  );

  const found = ownFilesOnly(verdicts(left.keys(), evidence, diffs), evidence, left, diffs);

  return [...found].flatMap(([path, verdict]) => (Verdict.$is("Own")(verdict) ? [path] : []));
};

test("a file both had commands on is left out, though the other's is known by name alone", () => {
  const files = { "a.md": "plan", "b.md": "mine" };

  const ranAt = (from: number) =>
    writer({
      "a.md": { ...command("plan"), at: { from: 0, to: 2 } },
      "b.md": { ...command("mine"), at: { from, to: from + 2 } },
    });

  expect(read(ranAt(5), writer({ "a.md": named }), files)).toEqual(["b.md"]);
  // The same command may have moved the other's text there, and put its own in a.md.
  expect(read(ranAt(0), writer({ "a.md": named }), files)).toEqual([]);
});

test("a file moved from one past the other's cut-short list may hold its text", () => {
  const mine = writer({ "a.md": command("plan"), "z.md": command() });

  expect(read(mine, writer({ "b.md": named }, ["b.md"]), { "a.md": "plan" })).toEqual([]);
  // Listed whole, theirs never held z.md.
  expect(read(mine, writer({ "b.md": command("other") }), { "a.md": "plan" })).toEqual(["a.md"]);
});

test("when both lists are cut short, a moved file may be in neither", () => {
  const mine = writer({ "a.md": command("plan") }, ["y.md"]);

  expect(read(mine, writer({ "b.md": named }, ["b.md"]), { "a.md": "plan" })).toEqual([]);
});

const tool = (removed: ReadonlyArray<string>, added: ReadonlyArray<string>): Claim => ({
  how: "edit",
  edits: [{ removed, added }],
});

test("text of a file that is gone stays out of one only this session's tools edited", () => {
  const theirs = writer({ "b.md": tool([], ["plan"]) });
  const mine = writer({ "a.md": tool([], ["mine"]) });

  expect(read(mine, theirs, { "a.md": "plan" })).toEqual([]);
  expect(read(mine, theirs, { "a.md": "mine" })).toEqual(["a.md"]);
});

test("so does text gone from a file still there, in whatever order the other wrote it", () => {
  const files = { "a.md": "plan", "b.md": "new" };
  const [put, took] = [tool(["new"], ["plan"]), tool(["plan"], ["new"])];

  for (const claims of [[put], [put, took], [took, put]])
    expect(
      read(
        writer({ "a.md": command("plan") }),
        { ...writer({}), claims: new Map([["b.md", claims]]) },
        files
      )
    ).toEqual([]);

  expect(
    read(writer({ "a.md": command("mine") }), writer({ "b.md": put }), { ...files, "a.md": "mine" })
  ).toEqual(["a.md"]);
});

test("nor is a file shown that may hold text moved from one the other changed by name alone", () => {
  const files = { "a.md": "plan", "b.md": "new" };
  const theirs = writer({ "b.md": named });
  const took: Claim = { how: "command", edits: [{ removed: ["plan"], added: ["new"] }] };

  expect(read(writer({ "a.md": command("plan"), "b.md": took }), theirs, files)).toEqual([]);
  expect(read(writer({ "a.md": command("plan"), "b.md": named }), theirs, files)).toEqual([]);
  // Past the end of the other's cut-short list, it may be one of theirs.
  expect(
    read(
      writer({ "a.md": command("plan"), "b.md": took }),
      writer({ "a0.md": command() }, ["a0.md"]),
      { ...files, "a0.md": "" }
    )
  ).toEqual([]);
  // This session's commands took nothing out of that file.
  expect(read(writer({ "a.md": command("plan") }), theirs, files)).toEqual(["a.md"]);
});
