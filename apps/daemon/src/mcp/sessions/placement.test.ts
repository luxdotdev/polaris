import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
  ApprovalDecision,
  Command,
  CommandId,
  CommandRejected,
  NotFound,
  NotGranted,
  SessionId,
  SessionPlacement,
} from "@polaris/protocol";
import { Effect, Fiber, Schema } from "effect";
import { Engine } from "../../engine/Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  type Fakes,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
} from "../../engine/testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { sessionsTool } from "../tools/history.ts";
import { sessionControl } from "./control.ts";
import { unavailableSessions } from "./index.ts";

const CALLER = SessionId.make("session_caller");

interface Call {
  readonly text: string;
  readonly isError: boolean;
  /** The started session's recorded directory, when the call started one. */
  readonly cwd: string | null;
}

const dir = (path: string) => {
  mkdirSync(path, { recursive: true });

  return realpathSync(path);
};

/**
 * A Workspace with one Worktree known at registration (`known`) and one made by hand after it
 * (`late`), and the caller's session in the Workspace root; then each input through `sessions`.
 */
const calls = (inputs: (paths: Paths) => ReadonlyArray<typeof Schema.Json.Type>) => {
  const root = tempDir();
  const repo = dir(fakeRepo(root));

  const paths = {
    repo,
    known: dir(join(`${repo}.worktrees`, "known")),
    late: dir(join(root, "by-hand")),
    outside: dir(join(root, "elsewhere")),
  };

  const fakes: Fakes = makeFakes();

  fakes.worktrees.set(repo, [
    { path: repo, branch: "main", head: "h0", isMain: true },
    { path: paths.known, branch: "known-branch", head: "h1", isMain: false },
  ]);

  const layer = engineLayer({
    filename: join(root, "state.sqlite"),
    fakes,
    drivers: [makeFakeDriver("codex")],
  });

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const engine = yield* Engine;
        const store = yield* EventStore;

        yield* engine.dispatch({
          commandId: cid(),
          deviceLabel: "test",
          command: Command.cases.RegisterWorkspace.make({ path: repo, name: "polaris" }),
        });
        const workspace = [...(yield* store.model).workspaces.values()][0]!;

        const start = (sessionId: SessionId, agentSessionId?: SessionId) =>
          engine.dispatch({
            commandId: cid(),
            deviceLabel: "test",
            agentSessionId,
            command: Command.cases.StartSession.make({
              sessionId,
              workspaceId: workspace.id,
              harness: "codex",
              placement: SessionPlacement.cases.InPlace.make({}),
              permissionMode: "auto",
              model: null,
              effort: null,
              prompt: "Work",
              attachments: [],
            }),
          });

        yield* start(CALLER);
        yield* waitFor((m) => m.sessions.get(CALLER)?.session.state === "working");
        // The caller's first start asks for a Grant; allowing it for the session covers the rest.
        const first = yield* Effect.forkChild(start(SessionId.make("session_first"), CALLER));

        const asked = yield* waitFor((m) =>
          [...(m.sessions.get(CALLER)?.pending.values() ?? [])].some((r) => r.kind === "grant")
        );

        const grant = [...asked.sessions.get(CALLER)!.pending.values()].find(
          (r) => r.kind === "grant"
        )!;

        yield* engine.dispatch({
          commandId: cid(),
          deviceLabel: "test",
          command: Command.cases.RespondToApproval.make({
            sessionId: CALLER,
            requestId: grant.id,
            decision: ApprovalDecision.cases.Allow.make({ remember: true, grantScope: "session" }),
          }),
        });
        yield* Fiber.join(first);
        fakes.worktrees.set(repo, [
          ...(fakes.worktrees.get(repo) ?? []),
          { path: paths.late, branch: "late-branch", head: "h2", isMain: false },
        ]);

        const tool = sessionsTool(CALLER, {
          ...unavailableSessions,
          control: sessionControl(store, engine),
        });

        return yield* Effect.forEach(inputs(paths), (input) =>
          Effect.gen(function* () {
            const result = yield* Effect.promise(() => tool.call(input));
            const text = result.content.map((part) => ("text" in part ? part.text : "")).join("\n");
            const id = /Session (\S+) is starting/.exec(text)?.[1];
            const model = yield* store.model;

            return {
              text,
              isError: result.isError === true,
              cwd:
                id === undefined
                  ? null
                  : (model.sessions.get(SessionId.make(id))?.session.cwd ?? null),
            } satisfies Call;
          })
        );
      }).pipe(Effect.provide(layer))
    )
  ).then((results) => ({ paths, results }));
};

type Paths = { repo: string; known: string; late: string; outside: string };

const existing = (path: string) => SessionPlacement.cases.ExistingWorktree.make({ path });

/** Tool input as it arrives over the wire, including the malformed kinds the schema refuses. */
const wire = (json: string): typeof Schema.Json.Type =>
  Schema.decodeUnknownSync(Schema.Json)(JSON.parse(json));

describe("sessions start runs where it's told", () => {
  test("ExistingWorktree runs in that Worktree, with or without workspaceId, even one made after registration", async () => {
    const { paths, results } = await calls((p) => [
      { verb: "start", prompt: "Work", placement: existing(p.known) },
      { verb: "start", prompt: "Work", placement: existing(p.late) },
      { verb: "start", prompt: "Work", workspaceId: "polaris", placement: existing(p.late) },
    ]);

    expect(results.map((r) => r.cwd)).toEqual([paths.known, paths.late, paths.late]);
    expect(results[0]!.text).toContain(`is starting in ${paths.known} on branch known-branch`);
  });

  test("cwd runs in the Worktree or Workspace that holds it, not the caller's", async () => {
    const { paths, results } = await calls((p) => [
      { verb: "start", prompt: "Work", cwd: p.late },
      { verb: "start", prompt: "Work", cwd: dir(join(p.known, "src")) },
      { verb: "start", prompt: "Work", cwd: p.repo },
    ]);

    expect(results.map((r) => r.cwd)).toEqual([paths.late, paths.known, paths.repo]);
  });
});

describe("a refused start names the field and the shape it takes", () => {
  test("a placement, cwd or Workspace this Host doesn't have", async () => {
    const { paths, results } = await calls((p) => [
      { verb: "start", prompt: "Work", placement: existing(p.outside) },
      { verb: "start", prompt: "Work", cwd: p.outside },
      { verb: "start", prompt: "Work", workspaceId: "dcai" },
    ]);

    expect(results.every((r) => r.isError && r.cwd === null)).toBe(true);
    expect(results[0]!.text).toContain(`placement.path: ${paths.outside} isn't a Worktree`);
    expect(results[0]!.text).toContain(paths.late);
    expect(results[1]!.text).toContain(`cwd: ${paths.outside} is in no Workspace or Worktree`);
    expect(results[1]!.text).toContain(paths.repo);
    expect(results[2]!.text).toContain('workspaceId: no Workspace "dcai"');
    expect(results[2]!.text).toContain("polaris (");
  });

  test("input the schema refuses", async () => {
    const { results } = await calls(() => [
      wire('{ "verb": "start", "prompt": "Work", "placement": { "_tag": "ExistingWorktree" } }'),
      wire(
        '{ "verb": "start", "prompt": "Work", "placement": { "_tag": "Existing", "path": "/x" } }'
      ),
      { verb: "start", prompt: "Work", workdir: "/x" },
      { verb: "send", sessionId: 3, prompt: "Hi" },
    ]);

    expect(results.map((r) => r.text.split("\n").slice(0, 2).join("\n"))).toEqual([
      'E-INPUT: sessions start: placement.path is missing\nFix: Give placement.path as string; placement takes { _tag: "ExistingWorktree", path: string }.',
      'E-INPUT: sessions start: placement is invalid\nFix: Give placement as { _tag: "InPlace" } | { _tag: "NewWorktree", branch: string, baseRef: string | null } | { _tag: "ExistingWorktree", path: string } | { _tag: "ReviewCheckout", checkoutId: string }.',
      "E-INPUT: sessions start: workdir isn't a field here\nFix: Remove workdir. Fields: sessionId, workspaceId, harness, placement, permissionMode, model, effort, serviceTier, prompt, attachments, cwd, verb.",
      "E-INPUT: sessions send: sessionId is invalid\nFix: Give sessionId as string.",
    ]);
  });
});

describe("a refused send or stop reads as a finding, never a thrown error", () => {
  const refusedWith = (
    error: CommandRejected | NotFound | NotGranted,
    input: typeof Schema.Json.Type
  ) =>
    sessionsTool(CALLER, { ...unavailableSessions, control: () => Effect.fail(error) })
      .call(input)
      .then((result) => [
        result.isError,
        result.content
          .map((p) => ("text" in p ? p.text : ""))
          .join("\n")
          .split("\n")
          .slice(0, 2)
          .join("\n"),
      ]);

  test.each([
    [
      new NotFound({ what: "session", id: "session_gone" }),
      { verb: "stop", sessionId: "session_gone" },
      'E-NOT-FOUND: No session "session_gone" on this Host\nFix: Call sessions with verb list to find its id.',
    ],
    [
      new CommandRejected({
        commandId: CommandId.make("c"),
        reason: "the session is working; wait for the Turn to end",
      }),
      { verb: "send", sessionId: "session_busy", prompt: "Also this" },
      "E-SESSION-ACTION: the session is working; wait for the Turn to end\nFix: If it is working, wait for its Turn to end (read_history shows it) and send again, or stop it first.",
    ],
    [
      new NotGranted({ what: "dispatch:SendTurn", needed: "turn" }),
      { verb: "send", sessionId: "session_busy", prompt: "Also this" },
      "E-NOT-GRANTED: dispatch:SendTurn needs the turn Grant\nFix: Ask the user to approve it in the Desktop App, then try again.",
    ],
  ] as const)("%#", async (error, input, text) => {
    expect(await refusedWith(error, input)).toEqual([true, text]);
  });
});
