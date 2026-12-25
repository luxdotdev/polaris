/**
 * Where Claude Code's shell was as each call started, to the receipt it backs (ADR 0011). The Turn is
 * a recording of Claude Code 2.1.355 with its PreToolUse hooks, its paths shortened.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { Options, PreToolUseHookInput, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { type DomainEvent, TurnId, TurnItem } from "@polaris/protocol";
import { Effect, Result } from "effect";
import type { HarnessEvent } from "../harness/HarnessDriver.ts";
import { applyCommandStartHook } from "../harness/claude/commandStarts.ts";
import { ClaudeTranslator } from "../harness/claude/translate.ts";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { completed, lookupReceipt, recorded, turn, withEntries } from "./claimDraft.testing.ts";

const T = TurnId.make("t1");

type Frame = { readonly hook: PreToolUseHookInput } | { readonly message: SDKMessage };

let dir = "";

let worktree = "";

let staging = "";

beforeEach(() => {
  dir = realpathSync.native(newTempDir("claude-directory-"));
  worktree = join(dir, "repo");
  staging = join(dir, "staging");
  mkdirSync(join(worktree, "sub"), { recursive: true });
  mkdirSync(staging);
});

afterEach(() => {
  removeTempDir(dir);
});

const fixture = () =>
  readFileSync(new URL("../harness/claude/fixtures/shell-directory.jsonl", import.meta.url), "utf8")
    .replaceAll("/work/", `${JSON.stringify(dir).slice(1, -1)}/`)
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      // SAFETY: the fixture holds the SDK's own hook inputs and messages, one per line.
      return JSON.parse(line) as Frame;
    });

/** The events of `frames`, each hook through the driver's own, with what it answered Claude Code. */
const run = async (frames: ReadonlyArray<Frame>) => {
  const events: Array<HarnessEvent> = [];
  const answers: Array<object> = [];
  const translator = new ClaudeTranslator(worktree);
  const options: Options = {};
  applyCommandStartHook(options, {}, translator, (list) => events.push(...list));
  const hook = options.hooks!.PreToolUse![0]!.hooks[0]!;
  translator.beginTurn(T);

  for (const frame of frames)
    if ("hook" in frame)
      answers.push(
        await hook(frame.hook, frame.hook.tool_use_id, { signal: new AbortController().signal })
      );
    else events.push(...translator.onMessage(frame.message));

  return { answers, entries: [turn(T, 0), ...(await recorded(events))] };
};

const receipt = (entries: ReadonlyArray<DomainEvent>, command: string) =>
  withEntries(
    (store) => Effect.result(lookupReceipt(store, { command }, worktree)),
    entries,
    "claude"
  ).then(
    Result.match({
      onFailure: ({ findings }) => findings.map(({ message }) => message).join("\n"),
      onSuccess: () => "verified",
    })
  );

const ELSEWHERE = /^No finished command/;

const UNKNOWN = /^The Harness didn't say which directory/;

test("a check verifies where the shell was in the worktree as it started, and only there", async () => {
  const { answers, entries } = await run(fixture());

  // In the worktree, below it, after a cd that failed, and after one outside was reset.
  for (const command of ["first", "in-sub", "after-failed", "after-reset", "last"])
    expect(await receipt(entries, `echo ${command}`), command).toBe("verified");

  // A subagent starts where the main shell is, and its own cd doesn't carry to its next call: that
  // one counts as in the worktree, and lacks only the exit code its result doesn't give.
  expect(await receipt(entries, "echo agent-after-cd")).toMatch(/without verifiable command/);
  expect(await receipt(entries, "echo agent-in-extra")).toMatch(ELSEWHERE);
  expect(await receipt(entries, "echo in-extra")).toMatch(ELSEWHERE);

  // The hook decides nothing, and gives the model nothing to read.
  expect(answers).toEqual(answers.map(() => ({})));
});

test("a call whose hook never came started somewhere unknown", async () => {
  const { entries } = await run(fixture().filter((frame) => "message" in frame));

  expect(await receipt(entries, "echo first")).toMatch(UNKNOWN);
});

test("a call counts where its directory led as it started, not where it leads at the end", async () => {
  const link = join(dir, "link");
  symlinkSync(staging, link, "junction");
  const frames = fixture().slice(0, 3);

  const { entries } = await run(
    frames.map((frame, at) => {
      if ("hook" in frame) return { hook: { ...frame.hook, cwd: link } };

      if (at < 2) return frame;

      return {
        get message() {
          renameSync(link, `${link}-moved`);
          symlinkSync(worktree, link, "junction");

          return frame.message;
        },
      };
    })
  );

  expect(await receipt(entries, "echo first")).toMatch(ELSEWHERE);
});

test("a command that changes to the worktree's full path verifies wherever it started", async () => {
  const command = `cd ${worktree} && bun test`;

  const placed = (root: string) =>
    completed(
      T,
      TurnItem.cases.CommandExecution.make({
        id: "placed",
        command,
        cwd: staging,
        realCwd: staging,
        ranOn: { root, tree: null },
        output: "",
        exitCode: 0,
        status: "completed",
      })
    );

  expect(await receipt([turn(T, 0), placed(worktree)], command)).toBe("verified");
  expect(await receipt([turn(T, 0), placed(staging)], command)).toMatch(ELSEWHERE);
});
