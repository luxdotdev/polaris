/**
 * The `origins` and `read_history` tools end to end (ADR 0111): a fake Harness writes files in a
 * real repository, real Checkpoints and `Origins` fingerprint them, and the tools answer through MCP.
 */
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  Command,
  DomainEvent,
  SessionId,
  SessionPlacement,
  ShareTarget,
  type TurnId,
  type Workspace,
} from "@polaris/protocol";
import { Deferred, Effect, Layer } from "effect";
import { CheckpointsLive } from "../../git/Checkpoints.ts";
import { gitText } from "../../git/git.ts";
import { makeRepo } from "../../git/testing.ts";
import { committedEvent } from "../../constellation/events.testing.ts";
import { ONE, sweepingEvents } from "../../constellation/sweeps/testing.ts";
import { Engine } from "../../engine/Engine.ts";
import {
  cid,
  completesTurns,
  engineLayer,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitForModel,
} from "../../engine/testing.ts";
import { Origins, OriginsConfig } from "../../origins/index.ts";
import { EventStore } from "../../store/EventStore.ts";
import { privacyRecords } from "../../sharedMemory/crossSession.testing.ts";
import { sessionOriginTools, sessionTools } from "../sessions/index.ts";
import { historyTools } from "./history.ts";
import type { BoundTool } from "./shared.ts";

const PROMPT = "Add a computeTotal helper that sums the cart";

const TOTAL = [
  "export function computeTotal(items: Array<number>) {",
  "  const total = items.reduce((sum, item) => sum + item, 0);",
  "  return total;",
  "}",
  "",
].join("\n");

const HUMAN = "export const greetingFromAPerson = 'hello, written by hand';\n";

const AGENT = SessionId.make("s-agent-writer");

const READER = SessionId.make("s-reader");

const layer = (repo: string, indexed: Deferred.Deferred<TurnId>) => {
  const claude = makeFakeDriver("claude", {
    onTurn: (input) => {
      if (input.prompt === PROMPT) {
        mkdirSync(dirname(join(repo, "src/total.ts")), { recursive: true });
        writeFileSync(join(repo, "src/total.ts"), TOTAL);
      }

      return completesTurns()(input);
    },
  });

  const engine = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [claude],
    checkpoints: CheckpointsLive,
    wrapStore: (store) => ({
      ...store,
      origins: {
        ...store.origins,
        record: (turn) =>
          store.origins
            .record(turn)
            .pipe(
              Effect.tap(() =>
                turn.sessionId === AGENT ? Deferred.succeed(indexed, turn.turnId) : Effect.void
              )
            ),
      },
    }),
  });

  return Layer.provideMerge(Origins.layer, engine).pipe(
    Layer.provide(Layer.succeed(OriginsConfig)({ backfillDelay: 0, backfillPause: 0 }))
  );
};

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const git = (repo: string, ...args: ReadonlyArray<string>) =>
  Effect.promise(() => gitText(repo, args, { config: "host" }));

const commitAll = (repo: string, message: string) =>
  Effect.gen(function* () {
    yield* git(repo, "add", "-A");
    yield* git(repo, "commit", "-q", "-m", message);

    return yield* git(repo, "rev-parse", "HEAD");
  });

const registerWorkspace = (repo: string) =>
  Effect.gen(function* () {
    yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));

    const model = yield* waitForModel(
      (m) => [...m.workspaces.values()].some((w) => w.path === repo),
      "the Origins Workspace is registered"
    );

    return [...model.workspaces.values()].find((w) => w.path === repo)!;
  });

/** Runs `prompt` as the Agent Session's first Turn and returns its committed completion. */
const firstTurn = (workspace: Workspace, sessionId: SessionId, prompt: string) =>
  Effect.gen(function* () {
    const ended = yield* committedEvent(
      (event) => DomainEvent.guards.TurnEnded(event) && event.turn.sessionId === sessionId
    );

    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId,
        workspaceId: workspace.id,
        harness: "claude",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt,
        attachments: [],
      })
    );

    const event = yield* ended;

    if (!DomainEvent.guards.TurnEnded(event))
      return yield* Effect.die(new Error("Expected TurnEnded"));
    expect(event.turn.status).toBe("completed");

    return event.turn.id;
  }).pipe(Effect.scoped);

const runOrigins = <A, E>(
  repo: string,
  run: (indexed: Deferred.Deferred<TurnId>) => Effect.Effect<A, E, Origins | Engine | EventStore>
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const indexed = yield* Deferred.make<TurnId>();

      return yield* run(indexed).pipe(Effect.provide(layer(repo, indexed)));
    }).pipe(Effect.timeout("25 seconds"))
  );

/** The reader's catalog as the Daemon serves it: the call's text and whether it was an error. */
const toolsFor = (caller: SessionId) =>
  Effect.gen(function* () {
    const store = yield* EventStore;

    const tools = historyTools(caller, {
      ...sessionTools(store),
      origins: sessionOriginTools(store, yield* Origins),
    });

    return (name: string, input: Parameters<BoundTool["call"]>[0]) =>
      Effect.promise(async () => {
        const result = await tools.find((tool) => tool.name === name)!.call(input);

        return {
          error: result.isError === true,
          text: result.content.map((part) => ("text" in part ? part.text : "")).join("\n"),
        };
      });
  });

test("origins names the session and Turn behind agent lines, committed or not, and read_history opens that Turn", async () => {
  const repo = await makeRepo();

  await runOrigins(repo, (indexed) =>
    Effect.gen(function* () {
      const workspace = yield* registerWorkspace(repo);
      const turnId = yield* firstTurn(workspace, AGENT, PROMPT);
      expect(yield* Deferred.await(indexed)).toBe(turnId);
      yield* firstTurn(workspace, READER, "What does computeTotal do?");
      const call = yield* toolsFor(READER);

      const uncommitted = yield* call("origins", { path: "src/total.ts", lines: "1-4" });

      expect(uncommitted.error).toBe(false);
      expect(uncommitted.text).toContain("- not committed: lines 1-4");
      expect(uncommitted.text).toContain(`${AGENT} · claude · idle · lines 1-4`);
      expect(uncommitted.text).toContain(`Turn 1 · ${turnId}`);
      expect(uncommitted.text).toContain(`prompt: "${PROMPT}"`);
      expect(uncommitted.text).toContain(`reply: "re: ${PROMPT}"`);
      expect(uncommitted.text).toContain(`read_history with turn (e.g. turn "${turnId}")`);
      expect(uncommitted.text).not.toContain(READER);

      const sha = yield* commitAll(repo, "Add computeTotal");
      const committed = yield* call("origins", { path: "src/total.ts" });

      expect(committed.text).toContain(`- ${sha.slice(0, 9)} "Add computeTotal"`);
      expect(committed.text).toContain(": lines 1-4");
      expect(committed.text).not.toContain("not committed");
      expect(committed.text).toContain(`Turn 1 · ${turnId}`);

      const byCommit = yield* call("origins", { commit: sha.slice(0, 10) });

      expect(byCommit.text).toContain(`Commit ${sha.slice(0, 10)}`);
      expect(byCommit.text).toContain(`${AGENT} · claude · idle`);
      expect(byCommit.text).toContain(`Turn 1 · ${turnId}`);

      writeFileSync(join(repo, "src/human.ts"), HUMAN);
      const humanSha = yield* commitAll(repo, "A greeting by hand");
      const human = yield* call("origins", { path: "src/human.ts", lines: "1" });

      expect(human.text).toContain(`- ${humanSha.slice(0, 9)} "A greeting by hand"`);
      expect(human.text).toContain("No Agent Session on this Host wrote these lines.");
      expect(human.text).not.toContain(AGENT);
      expect((yield* call("origins", { commit: humanSha })).text).toContain(
        "No Agent Session on this Host wrote the lines this commit added."
      );

      const turn = yield* call("read_history", { turn: turnId });

      expect(turn.error).toBe(false);
      expect(turn.text).toContain(`Session ${AGENT}`);
      expect(turn.text).toContain(`Turn ${turnId} is Turn 1 of 1`);
      expect(turn.text).toContain(`Prompt: ${PROMPT}`);
      expect(turn.text).toContain(`Assistant: re: ${PROMPT}`);

      const { expose, publish } = privacyRecords(yield* EventStore);
      yield* expose(AGENT);
      expect(yield* publish(ShareTarget.cases.Session.make({ sessionId: READER }), "revoked")).toBe(
        true
      );

      for (const query of [{ path: "src/total.ts" }, { commit: sha }]) {
        const hidden = yield* call("origins", query);
        expect(hidden.error).toBe(false);
        expect(hidden.text).not.toContain(AGENT);
        expect(hidden.text).not.toContain(turnId);
        expect(hidden.text).not.toContain(PROMPT);
      }
    })
  );
}, 60_000);

test("origins holds another session's Turns from a pair's worker of running paired Sweeps", async () => {
  const repo = await makeRepo();

  await runOrigins(repo, (indexed) =>
    Effect.gen(function* () {
      const workspace = yield* registerWorkspace(repo);
      const turnId = yield* firstTurn(workspace, AGENT, PROMPT);
      expect(yield* Deferred.await(indexed)).toBe(turnId);
      yield* firstTurn(workspace, ONE, "Sweep src for security flaws");
      const sha = yield* commitAll(repo, "Add computeTotal");
      const call = yield* toolsFor(ONE);

      expect((yield* call("origins", { path: "src/total.ts" })).text).toContain(
        `Turn 1 · ${turnId}`
      );

      // ONE becomes the worker of SR-1 while SR's pairs sweep.
      yield* (yield* EventStore).commit({
        commandId: null,
        decide: () => Effect.succeed([...sweepingEvents()]),
      });

      for (const query of [{ path: "src/total.ts" }, { commit: sha }]) {
        const held = yield* call("origins", query);

        expect(held.error).toBe(false);
        expect(held.text).toContain(
          "1 other Agent Session wrote them too; you work alone until SR settles, so their Turns are held from you."
        );
        expect(held.text).not.toContain(AGENT);
        expect(held.text).not.toContain(turnId);
        expect(held.text).not.toContain(PROMPT);
      }
    })
  );
}, 60_000);

test("origins refuses a path outside the checkout and input that names neither or both", async () => {
  const repo = await makeRepo();

  await runOrigins(repo, () =>
    Effect.gen(function* () {
      const workspace = yield* registerWorkspace(repo);
      yield* firstTurn(workspace, READER, "hello there");
      const call = yield* toolsFor(READER);

      const outside = yield* call("origins", { path: "../../etc/passwd" });
      expect(outside.error).toBe(true);
      expect(outside.text).toContain("E-NOT-FOUND");

      for (const input of [{}, { path: "a.ts", commit: "abcd" }, { commit: "abcd", lines: "1" }]) {
        const refused = yield* call("origins", input);
        expect(refused.error).toBe(true);
        expect(refused.text).toContain("Give either path (with optional lines) or commit");
      }

      const backwards = yield* call("origins", { path: "a.ts", lines: "9-3" });
      expect(backwards.text).toContain("lines must be a range from 1");
    })
  );
}, 60_000);
