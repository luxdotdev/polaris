import { describe, expect, test } from "bun:test";
import { SessionId, WorkspaceId } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { rowDetail } from "../copy.ts";
import { insideEmpty } from "./copy.ts";
import {
  INSIDE_CAP,
  insideFeed,
  type InsideGroup,
  insideSession,
  insideWorkspace,
  mergeInside,
} from "./inside.ts";
import { edit, items, model, sessionModel, turn } from "./inside.testing.ts";
import type { SessionTarget, WorkspaceTarget } from "./state.ts";

const atlas: WorkspaceTarget = {
  kind: "workspace",
  hostKey: "local",
  workspaceId: WorkspaceId.make("atlas"),
  title: "atlas",
  rowId: "atlas",
};

const retry: SessionTarget = {
  kind: "session",
  hostKey: "local",
  sessionId: SessionId.make("s1"),
  title: "Retry webhooks",
  rowId: "s1",
};

const titles = (groups: ReadonlyArray<InsideGroup>) =>
  groups.map((g) => [g.id, g.items.map((i) => i.title)]);

describe("inside a Workspace (ENG-1370)", () => {
  test("its own sessions, needs you first, then its Worktrees; no main checkout, no worker's", () => {
    expect(titles(insideWorkspace(items, model, atlas, ""))).toEqual([
      ["sessions", ["Trim the bundle", "Retry webhooks"]],
      ["worktrees", ["retry-webhooks", "0123456"]],
    ]);
  });

  test("typing keeps the matching rows of each group; a Worktree is found by its session", () => {
    expect(titles(insideWorkspace(items, model, atlas, "retry"))).toEqual([
      ["sessions", ["Retry webhooks"]],
      ["worktrees", ["retry-webhooks"]],
    ]);
    expect(insideWorkspace(items, model, atlas, "invoice")).toEqual([]);
  });

  test("a Worktree names the session it opens; one without a session names none", () => {
    const worktrees = insideWorkspace(items, model, atlas, "").at(-1)?.items ?? [];

    expect(worktrees.map(rowDetail)).toEqual(["Retry webhooks", ""]);
  });
});

describe("inside a session (ENG-1370)", () => {
  const session = sessionModel([
    turn(0, "Read the queue\nand say how it retries", [edit("e0", "src/queue.ts")]),
    turn(1, "Add a backoff", [
      edit("e1", "/code/atlas/src/retry.ts"),
      edit("e2", "src/queue.ts"),
      edit("e3", "src/never.ts", "failed"),
      edit("e4", "/etc/hosts"),
    ]),
    turn(2, "Explain it"),
  ]);

  test("its Turns, newest first, then the files changed under its folder, latest first", () => {
    expect(titles(insideSession(retry, session, ""))).toEqual([
      ["turns", ["Explain it", "Add a backoff", "Read the queue"]],
      ["files", ["queue.ts", "retry.ts"]],
    ]);
  });

  test("a file several Turns changed stands at the last one", () => {
    const files = insideSession(retry, session, "queue.ts").at(-1)?.items ?? [];

    expect(files).toMatchObject([{ path: "src/queue.ts", turnId: "t1", number: 2 }]);
  });

  test("the group with the best match leads: a file's name beats letters scattered in a prompt", () => {
    const scattered = sessionModel([
      turn(0, "Record the glossary terms for Review", [edit("e0", "src/serve.ts")]),
    ]);

    expect(titles(insideSession(retry, scattered, "serve"))).toEqual([
      ["files", ["serve.ts"]],
      ["turns", ["Record the glossary terms for Review"]],
    ]);
  });

  test("a long session lists the cap and counts the rest; typing finds one past it", () => {
    const long = sessionModel(
      Array.from({ length: INSIDE_CAP + 7 }, (_, n) => turn(n, `prompt ${n} end`))
    );

    const [turns] = insideSession(retry, long, "");

    expect([turns?.items.length, turns?.overflow]).toEqual([INSIDE_CAP, 7]);
    expect(titles(insideSession(retry, long, "prompt 0 end"))[0]?.[1]).toContain("prompt 0 end");
  });

  test("a Turn that arrives while a row is focused leaves the shown rows in place", () => {
    const before = insideSession(retry, session, "");
    const focused = before[0]?.items[0]?.id ?? null;
    const more = sessionModel([...session.turns, turn(3, "Ship it")]);
    const [turns] = mergeInside(before, insideSession(retry, more, ""), focused);

    expect(turns?.items.map((i) => i.title).slice(0, 3)).toEqual([
      "Explain it",
      "Add a backoff",
      "Read the queue",
    ]);
    expect(turns?.items.map((i) => i.title)).toContain("Ship it");
  });
});

test("a late row that matches better never moves a group already shown", () => {
  const one = sessionModel([turn(0, "serve it", [edit("e0", "src/observer.ts")])]);
  const more = sessionModel([...one.turns, turn(1, "Tidy", [edit("e1", "serve")])]);
  const before = insideSession(retry, one, "serve");

  expect(before.map((g) => g.id)).toEqual(["turns", "files"]);

  const next = insideSession(retry, more, "serve");

  expect(next.map((g) => g.id)).toEqual(["files", "turns"]);
  expect(mergeInside(before, next, null).map((g) => g.id)).toEqual(["turns", "files"]);
});

describe("what the list says with no rows", () => {
  test("only a session whose Turns have all arrived says it has none", () => {
    const bools = [true, false];

    forEveryCombination(
      { synchronized: bools, connected: bools, text: ["", "zz"] },
      ({ synchronized, connected, text }) => {
        const said = insideEmpty("session", insideFeed(synchronized, connected), text);

        if (synchronized) expect(said).toMatch(text === "" ? /^No turns yet$/ : /matches “zz”$/);
        else expect(said).toMatch(connected ? /^Reading/ : /^Connect the host/);
      }
    );
  });
});
