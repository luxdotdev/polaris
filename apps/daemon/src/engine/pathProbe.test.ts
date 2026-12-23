import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Actor, Command, CommandId, TurnId, WorkspaceId } from "@polaris/protocol";
import { Effect } from "effect";
import { emptyModel } from "../store/model.ts";
import { decide, type DecideContext } from "./decider.ts";
import { probePath } from "./pathProbe.ts";
import { tempDir } from "./testing.ts";

const context = (pathProbe: DecideContext["pathProbe"]): DecideContext => ({
  commandId: CommandId.make("c1"),
  now: "2026-12-23T00:00:00.000Z",
  deviceLabel: "MacBook",
  actor: Actor.cases.Client.make({}),
  newTurnId: TurnId.make("unused"),
  newWorkspaceId: WorkspaceId.make("ws1"),
  attachments: [],
  pathProbe,
  canSteer: false,
  canSwitchModel: false,
  canStopBackground: false,
  canBackgroundCommand: false,
  runningCommands: [],
  namedTurn: null,
  judgedSummary: null,
});

/** The refusal of registering the folder at `path` on `os`, or null when it is registered. */
const refusal = (path: string, os: string) => {
  const answer = Effect.runSync(
    decide(
      emptyModel,
      Command.cases.RegisterWorkspace.make({ path, name: null }),
      context(probePath(path, os))
    ).pipe(
      Effect.as(null),
      Effect.catchTag("CommandRejected", (error) => Effect.succeed(error.reason))
    )
  );

  return answer;
};

/** A folder whose path has 260 characters, a git repository or not. */
const longFolder = (git: boolean) => {
  const base = tempDir();
  const root = join(base, "w".repeat(100), "w".repeat(260 - base.length - 102));
  mkdirSync(git ? join(root, ".git") : root, { recursive: true });

  return root;
};

test("a repository too deep for git on Windows isn't registered, and the refusal says the limit", () => {
  const repo = longFolder(true);

  expect(refusal(repo, "win32")).toMatch(
    /too long for git on Windows.*260 characters.*at most 248/
  );
  expect(refusal(repo, "linux")).toBeNull();
});

test("a long folder without git is registered on Windows", () => {
  expect(refusal(longFolder(false), "win32")).toBeNull();
});
