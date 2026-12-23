import { describe, expect, test } from "bun:test";
import { type GitDiffSpec, SessionId } from "@polaris/protocol";
import { Data } from "effect";
import type { DiffSource } from "./source.ts";
import { type Fetched, failureOf, loadReviewDiff, type ReviewDiff } from "./load.ts";

const Specs = Data.taggedEnum<GitDiffSpec>();

const SOURCE: DiffSource = { hostKey: "local", cwd: "/repo", sections: [], key: "k" };

const fetched = (): ReadonlyArray<Fetched> => [
  {
    section: {
      id: "t1",
      divider: null,
      spec: Specs.Range({ base: "a", head: "b" }),
      base: "a",
      next: "b",
    },
    bytes: new TextEncoder().encode("diff --git a/x b/x\n"),
    files: [
      {
        key: "t1:x",
        index: 0,
        section: "t1",
        fingerprint: "f",
        generated: false,
        test: false,
        file: {
          path: "x",
          oldPath: null,
          status: "modified",
          offset: 0,
          length: 19,
          additions: 1,
          deletions: 0,
          binary: false,
          generated: null,
        },
      },
    ],
    others: null,
  },
];

const water = { sessionId: SessionId.make("s2"), title: "Water the plums" };

/** Two Turns: the first left out x and y, the second shows y and left out x again, and z. */
const shared = (): ReadonlyArray<Fetched> => {
  const first = fetched()[0]!;
  const file = first.files[0]!;
  const shows = (path: string) => [{ ...file, key: path, file: { ...file.file, path } }];

  const trees = { base: "tree1", next: "tree2" };

  return [
    {
      ...first,
      section: { ...first.section, ...trees },
      files: shows("mine.ts"),
      others: {
        files: [
          { path: "x", status: "modified", by: [water] },
          { path: "y", status: "modified", by: [] },
        ],
        more: 0,
      },
    },
    {
      ...first,
      section: { ...first.section, id: "t2" },
      files: shows("y"),
      others: {
        files: [
          { path: "x", status: "modified", by: [water] },
          { path: "z", status: "added", by: [] },
        ],
        more: 0,
      },
    },
  ];
};

const run = (deps: Partial<Parameters<typeof loadReviewDiff>[1]>) => {
  const states: Array<ReviewDiff> = [];
  let current: ReviewDiff = { kind: "loading" };

  const load = loadReviewDiff(SOURCE, {
    fetch: () => Promise.resolve(fetched()),
    parse: () => Promise.resolve(),
    live: () => true,
    set: (next) => {
      current = "kind" in next ? next : next(current);
      states.push(current);
    },
    ...deps,
  });

  return { load, states, last: () => current };
};

describe("loadReviewDiff", () => {
  test("a parse that throws rejects, and the view shows it failed instead of a blank pane", async () => {
    const { load, last } = run({
      parse: () => Promise.reject(new Error("hunk line count mismatch")),
    });

    expect(
      await load.then(
        () => null,
        (cause: unknown) => cause
      )
    ).toBeInstanceOf(Error);
    expect(last()).toMatchObject({ kind: "ready", complete: false });
    expect(failureOf(new Error("hunk line count mismatch"))).toEqual({
      kind: "failed",
      error: { code: "ReviewDiffFailed", message: "hunk line count mismatch" },
    });
  });

  test("a fetch error is a failed state; a parsed diff completes", async () => {
    const failed = run({
      fetch: () => Promise.resolve({ code: "GitError", message: "bad revision" }),
    });

    await failed.load;
    expect(failed.last()).toEqual({
      kind: "failed",
      error: { code: "GitError", message: "bad revision" },
    });

    const done = run({});

    await done.load;
    expect(done.last()).toMatchObject({ kind: "ready", complete: true, size: 19 });
  });

  test("other sessions' files are listed once, never one the review shows", async () => {
    const { load, last } = run({ fetch: () => Promise.resolve(shared()) });

    await load;
    expect(last()).toMatchObject({
      others: {
        files: [
          { path: "x", by: [water] },
          { path: "z", by: [] },
        ],
        more: 0,
      },
    });
  });

  test("a file's context is read from the trees its section was diffed on", async () => {
    const { load, last } = run({ fetch: () => Promise.resolve(shared()) });

    await load;
    expect(last()).toMatchObject({
      source: {
        sections: [
          { base: "tree1", next: "tree2" },
          { base: "a", next: "b" },
        ],
      },
    });
  });
});
