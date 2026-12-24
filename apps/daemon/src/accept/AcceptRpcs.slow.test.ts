/**
 * Accepting end to end on a real repository: a fake Harness edits files in
 * its Turns, real checkpoints are captured, then `AcceptTurns` (with and
 * without reverting) and the accept RPCs plan, draft, commit and push.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AcceptBranch,
  AcceptRefused,
  Command,
  CommandRejected,
  DomainEvent,
  SessionId,
  SessionPlacement,
  TurnItem,
  TurnId,
  TurnTrigger,
} from "@polaris/protocol";
import { Deferred, Effect, Layer, Option, Predicate, Result, Stream } from "effect";
import { RpcTest } from "effect/rpc";
import { Engine } from "../engine/Engine.ts";
import {
  cid,
  engineLayer,
  type FakeDriver,
  makeFakeDriver,
  makeFakes,
  tempDir as engineDir,
  waitForModel,
} from "../engine/testing.ts";
import { CheckpointsLive } from "../git/Checkpoints.ts";
import { gitText } from "../git/git.ts";
import { makeRepo, removeTempDir, tempDir, write } from "../git/testing.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { HarnessRegistry } from "../services.ts";
import { EventStore } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import { AcceptRpcs, AcceptRpcsLive } from "./AcceptRpcs.ts";
import { committedTurnIds } from "./commit.ts";

const cleanup: Array<string> = [];

afterEach(() => {
  for (const dir of cleanup.splice(0)) removeTempDir(dir);
});

const DRAFT = JSON.stringify({
  title: "Add the greeting and the farewell",
  body: "Both files are new.",
  prTitle: "Greeting and farewell",
  prBody: "Adds two files.",
  turnTitles: ["Add the greeting", "Add the farewell"],
});

/** Each Turn writes `<name>.txt` for a prompt `<name>[:<content>]`; the draft Turn answers JSON. */
const harness = (repo: string): FakeDriver =>
  makeFakeDriver("claude", {
    onTurn: (input) => {
      const drafting = input.turnId.endsWith("accept-draft-turn");

      const [name, content = name] = input.prompt.split(":");

      if (!drafting) write(repo, `${name}.txt`, `${content}\n`);

      return [
        HarnessEvent.TurnStarted({ turnId: input.turnId, prompt: input.prompt }),
        HarnessEvent.ItemCompleted({
          turnId: input.turnId,
          item: TurnItem.cases.AssistantMessage.make({
            id: `m-${input.turnId}`,
            text: drafting ? `Here it is:\n${DRAFT}` : `wrote ${input.prompt}`,
          }),
        }),
        HarnessEvent.TurnEnded({ turnId: input.turnId, status: "completed", error: null }),
      ];
    },
  });

const setup = (
  repo: string,
  archived?: Deferred.Deferred<SessionId>,
  claude: FakeDriver = harness(repo)
) => {
  const engine = engineLayer({
    filename: join(engineDir(), "state.sqlite"),
    fakes: {
      ...makeFakes(),
      onArchived: (id) =>
        archived ? Deferred.succeed(archived, id).pipe(Effect.asVoid) : Effect.void,
    },
    drivers: [claude],
    checkpoints: CheckpointsLive,
  });

  const registry = Layer.succeed(HarnessRegistry)({
    get: () => Effect.succeed(claude.driver),
    all: Effect.succeed([claude.driver]),
  });

  return Layer.merge(engine, AcceptRpcsLive.pipe(Layer.provide(engine), Layer.provide(registry)));
};

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const sessionId = SessionId.make("s-accept");

/** Registers `repo` (once), then runs one Turn per prompt in session `id`; answers the Turn ids. */
const runTurns = (repo: string, prompts: ReadonlyArray<string>, id = sessionId) =>
  Effect.gen(function* () {
    const registered = (m: ReadModel) => [...m.workspaces.values()].some((w) => w.path === repo);

    if (!registered(yield* Effect.flatMap(EventStore, (store) => store.model))) {
      yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
    }

    const model = yield* waitForModel(registered);
    const workspace = [...model.workspaces.values()].find((w) => w.path === repo)!;

    for (const [i, prompt] of prompts.entries()) {
      yield* dispatch(
        i === 0
          ? Command.cases.StartSession.make({
              sessionId: id,
              workspaceId: workspace.id,
              harness: "claude",
              placement: SessionPlacement.cases.InPlace.make({}),
              permissionMode: "supervised",
              model: null,
              effort: null,
              prompt,
              attachments: [],
            })
          : Command.cases.SendTurn.make({ sessionId: id, prompt, attachments: [] })
      );
      yield* waitForModel((m) => {
        const turn = m.sessions.get(id)?.turns[i];

        return turn?.status === "completed" && turn.checkpointAfter !== null;
      });
    }

    const done = yield* waitForModel((m) => m.sessions.get(id)?.session.state === "idle");

    return done.sessions.get(id)!.turns.map((t) => t.id);
  });

/** Waits for the session's Turn at `index` to end with its after-checkpoint; answers its id. */
const settled = (index: number) =>
  waitForModel((m) => {
    const turn = m.sessions.get(sessionId)?.turns[index];

    return turn?.status === "completed" && turn.checkpointAfter !== null;
  }).pipe(Effect.map((m) => m.sessions.get(sessionId)!.turns[index]!.id));

/** A Turn the Harness starts by itself, in which `edit` changes the checkout. */
const continueTurn = (claude: FakeDriver, id: string, edit: () => void) =>
  Effect.gen(function* () {
    const turnId = TurnId.make(id);
    const native = claude.latest(sessionId)!;
    native.emit(
      HarnessEvent.TurnStarted({
        turnId,
        prompt: null,
        trigger: TurnTrigger.cases.BackgroundTasksReported.make({ tasks: [] }),
      })
    );

    const started = yield* waitForModel(
      (m) => m.sessions.get(sessionId)?.turns.at(-1)?.id === turnId
    );

    edit();
    native.emit(
      HarnessEvent.ItemCompleted({
        turnId,
        item: TurnItem.cases.AssistantMessage.make({ id: `m-${id}`, text: `reply of ${id}` }),
      }),
      HarnessEvent.TurnEnded({ turnId, status: "completed", error: null })
    );

    return yield* settled(started.sessions.get(sessionId)!.turns.length - 1);
  });

const accept = (throughTurnId: TurnId, revertLaterTurns: boolean) =>
  Effect.gen(function* () {
    yield* dispatch(Command.cases.AcceptTurns.make({ sessionId, throughTurnId, revertLaterTurns }));
    const model = yield* Effect.flatMap(EventStore, (store) => store.model);
    const record = model.sessions.get(sessionId)!;
    expect(
      record.turns.find((turn) => turn.index === record.session.acceptedThroughIndex)?.id
    ).toBe(throughTurnId);
  });

const acceptAndRevert = (throughTurnId: TurnId, revertedTurnId: TurnId) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const commits = yield* store.subscribe({ sessionId });
    yield* accept(throughTurnId, true);

    const result = yield* commits.pipe(
      Stream.filterMap((item) => {
        if (!Predicate.isTagged(item, "Event")) return Result.failVoid;
        const event = item.envelope.event;

        return DomainEvent.guards.TurnsReverted(event) ? Result.succeed(event) : Result.failVoid;
      }),
      Stream.runHead
    );

    expect(Option.getOrThrow(result)).toMatchObject({
      toTurnId: throughTurnId,
      revertedTurnIds: [revertedTurnId],
    });
  });

const withRepo = async () => {
  const repo = await makeRepo();
  const remote = tempDir("polaris-remote-");
  cleanup.push(repo, remote);
  await gitText(remote, ["init", "-q", "--bare", "-b", "main"]);
  await gitText(repo, ["remote", "add", "origin", remote]);
  await gitText(repo, ["push", "-q", "origin", "main"]);
  await gitText(repo, ["remote", "set-head", "origin", "main"]);

  return { repo, remote };
};

describe("accepting an Agent Session's work", () => {
  test("plan, draft, commit on a new branch, push", async () => {
    const { repo, remote } = await withRepo();

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const turns = yield* runTurns(repo, ["hello", "bye", "later"]);
          const client = yield* RpcTest.makeClient(AcceptRpcs);
          const through = turns[1]!;

          const refused = yield* client["session.commitAccepted"]({
            sessionId,
            throughTurnId: through,
            branch: AcceptBranch.cases.Current.make({}),
            granularity: "single",
            title: "x",
            body: "",
            turnTitles: [],
          }).pipe(Effect.flip);

          expect(refused).toEqual(
            new AcceptRefused({ reason: "accept the Turns through Turn 2 first" })
          );

          yield* accept(through, false);
          const plan = yield* client["session.acceptPlan"]({ sessionId, throughTurnId: through });
          expect(plan.turns.map((t) => t.title)).toEqual(["hello", "bye"]);
          expect(plan).toMatchObject({
            laterTurns: 1,
            branch: "main",
            defaultBranch: "main",
            worktree: false,
            files: 2,
            additions: 2,
            deletions: 0,
          });
          expect(plan.remote?.name).toBe("origin");

          // Null: through the latest Turn, so the later one is in the plan too.
          const latest = yield* client["session.acceptPlan"]({ sessionId, throughTurnId: null });
          expect(latest).toMatchObject({ laterTurns: 0 });
          expect(latest.turns).toHaveLength(plan.turns.length + 1);

          const draft = yield* client["session.draftAccept"]({ sessionId, throughTurnId: through });
          expect(draft).toMatchObject({
            source: "harness",
            title: "Add the greeting and the farewell",
            turnTitles: ["Add the greeting", "Add the farewell"],
          });

          const committed = yield* client["session.commitAccepted"]({
            sessionId,
            throughTurnId: through,
            branch: AcceptBranch.cases.Create.make({ name: "polaris/greetings" }),
            granularity: "per-turn",
            title: draft.title,
            body: draft.body,
            turnTitles: draft.turnTitles,
          });

          expect(committed).toMatchObject({ branch: "polaris/greetings", base: "main" });
          expect(committed.commits).toHaveLength(2);
          expect(
            yield* Effect.promise(() => gitText(repo, ["log", "--format=%s", "-n", "3"]))
          ).toBe("Add the farewell\nAdd the greeting\ninitial");
          // Turn 3's file is still there, uncommitted.
          expect(yield* Effect.promise(() => gitText(repo, ["status", "--porcelain"]))).toBe(
            "?? later.txt"
          );

          const again = yield* client["session.acceptPlan"]({ sessionId, throughTurnId: through });
          expect(again.turns).toEqual([]);

          const pushed = yield* client["session.pushAccepted"]({
            sessionId,
            branch: "polaris/greetings",
          });

          expect(pushed.remote.url).toBe(remote);
          expect(
            yield* Effect.promise(() => gitText(remote, ["rev-parse", "polaris/greetings"]))
          ).toBe(committed.commits[1]!);
        }).pipe(Effect.provide(setup(repo)))
      )
    );
  }, 60_000);

  test("a Turn the Harness started joins its user Turn's commit", async () => {
    const { repo } = await withRepo();
    const claude = harness(repo);
    const current = AcceptBranch.cases.Current.make({});

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const [hello] = yield* runTurns(repo, ["hello"]);

          const reported = yield* continueTurn(claude, "reported", () => {
            write(repo, "hello.txt", "hello again\n");
            write(repo, "extra.txt", "extra\n");
          });

          yield* dispatch(
            Command.cases.SendTurn.make({ sessionId, prompt: "bye", attachments: [] })
          );
          const bye = yield* settled(2);
          const late = yield* continueTurn(claude, "late", () => write(repo, "late.txt", "late\n"));
          const client = yield* RpcTest.makeClient(AcceptRpcs);

          const refused = yield* client["session.commitAccepted"]({
            sessionId,
            throughTurnId: bye,
            branch: current,
            granularity: "per-turn",
            title: "x",
            body: "",
            turnTitles: [],
          }).pipe(Effect.flip);

          expect(refused).toEqual(
            new AcceptRefused({ reason: "accept the Turns through Turn 2 first" })
          );
          yield* accept(bye, false);

          const plan = yield* client["session.acceptPlan"]({ sessionId, throughTurnId: bye });
          expect(plan.turns.map(({ turnId, title, files }) => ({ turnId, title, files }))).toEqual([
            { turnId: reported, title: "hello", files: 2 },
            { turnId: bye, title: "bye", files: 1 },
          ]);

          const draft = yield* client["session.draftAccept"]({ sessionId, throughTurnId: bye });
          expect(draft.turnTitles).toEqual(["Add the greeting", "Add the farewell"]);
          const asked = claude.sessions.flatMap(({ turns }) => turns).at(-1)!.prompt;
          expect(asked).toContain("turnTitles: 2 commit titles");
          expect(asked).toContain("the work of turns 1–2");
          expect(asked).toContain("wrote hello\n\nreply of reported");

          const committed = yield* client["session.commitAccepted"]({
            sessionId,
            throughTurnId: bye,
            branch: current,
            granularity: "per-turn",
            title: draft.title,
            body: draft.body,
            turnTitles: draft.turnTitles,
          });

          expect(committed.commits).toHaveLength(2);
          expect(
            yield* Effect.promise(() =>
              gitText(repo, ["show", "--format=", "--name-only", committed.commits[0]!])
            )
          ).toBe("extra.txt\nhello.txt");
          expect(
            yield* Effect.promise(() =>
              gitText(repo, ["show", `${committed.commits[0]!}:hello.txt`])
            )
          ).toBe("hello again");
          expect(yield* Effect.promise(() => committedTurnIds(repo, sessionId))).toEqual(
            new Set([hello!, reported, bye])
          );

          // Its user Turn is committed already: a commit of its own, under the same prompt.
          const rest = yield* client["session.acceptPlan"]({ sessionId, throughTurnId: late });
          expect(rest.turns.map(({ turnId, title }) => ({ turnId, title }))).toEqual([
            { turnId: late, title: "bye" },
          ]);
          yield* accept(late, false);
          yield* client["session.commitAccepted"]({
            sessionId,
            throughTurnId: late,
            branch: current,
            granularity: "single",
            title: "Late",
            body: "",
            turnTitles: [],
          });
          expect(
            yield* Effect.promise(() => gitText(repo, ["show", "--format=%s", "--name-only"]))
          ).toBe("Late\n\nlate.txt");
        }).pipe(Effect.provide(setup(repo, undefined, claude)))
      )
    );
  }, 60_000);

  test("accepting through an earlier Turn can revert the later ones", async () => {
    const { repo } = await withRepo();

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const turns = yield* runTurns(repo, ["keep", "drop"]);
          yield* acceptAndRevert(turns[0]!, turns[1]!);

          expect(yield* Effect.promise(() => Bun.file(join(repo, "drop.txt")).exists())).toBe(
            false
          );
          expect(readFileSync(join(repo, "keep.txt"), "utf8")).toBe("keep\n");
        }).pipe(Effect.provide(setup(repo)))
      )
    );
  }, 60_000);

  test("reverting the later Turns also reverts one the Harness started", async () => {
    const { repo } = await withRepo();
    const claude = harness(repo);

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const turns = yield* runTurns(repo, ["keep"]);

          const later = yield* continueTurn(claude, "later", () => {
            write(repo, "keep.txt", "changed later\n");
            write(repo, "later.txt", "later\n");
          });

          yield* acceptAndRevert(turns[0]!, later);

          expect(readFileSync(join(repo, "keep.txt"), "utf8")).toBe("keep\n");
          expect(yield* Effect.promise(() => Bun.file(join(repo, "later.txt")).exists())).toBe(
            false
          );
        }).pipe(Effect.provide(setup(repo, undefined, claude)))
      )
    );
  }, 60_000);

  test("a revert that would restore another session's files in the same directory is refused", async () => {
    const { repo } = await withRepo();
    const other = SessionId.make("s-other");

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const turns = yield* runTurns(repo, ["keep", "shared:mine"]);
          yield* runTurns(repo, ["shared:theirs"], other);

          const refused = yield* dispatch(
            Command.cases.AcceptTurns.make({
              sessionId,
              throughTurnId: turns[0]!,
              revertLaterTurns: true,
            })
          ).pipe(Effect.flip);

          expect(refused).toBeInstanceOf(CommandRejected);
          expect(
            String(Predicate.isTagged(refused, "CommandRejected") && refused.reason)
          ).toContain(
            "another Agent Session in this checkout changed files the revert would restore"
          );
          expect(readFileSync(join(repo, "shared.txt"), "utf8")).toBe("theirs\n");
          const model = yield* Effect.flatMap(EventStore, (store) => store.model);
          expect(model.sessions.get(sessionId)?.session.acceptedThroughIndex ?? null).toBeNull();
        }).pipe(Effect.provide(setup(repo)))
      )
    );
  }, 60_000);

  test("another session in the same directory with disjoint files doesn't stop a revert", async () => {
    const { repo } = await withRepo();
    const other = SessionId.make("s-other");

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const turns = yield* runTurns(repo, ["keep", "drop"]);
          yield* runTurns(repo, ["theirs"], other);
          yield* acceptAndRevert(turns[0]!, turns[1]!);

          expect(yield* Effect.promise(() => Bun.file(join(repo, "drop.txt")).exists())).toBe(
            false
          );
          expect(readFileSync(join(repo, "theirs.txt"), "utf8")).toBe("theirs\n");
        }).pipe(Effect.provide(setup(repo)))
      )
    );
  }, 60_000);

  test("archiving the session drops its committed-Turn marks", async () => {
    const { repo } = await withRepo();
    const marks = () => gitText(repo, ["for-each-ref", "refs/polaris/committed/"]);
    const archived = Deferred.makeUnsafe<SessionId>();

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const turns = yield* runTurns(repo, ["one"]);
          const client = yield* RpcTest.makeClient(AcceptRpcs);

          yield* accept(turns[0]!, false);
          yield* client["session.commitAccepted"]({
            sessionId,
            throughTurnId: turns[0]!,
            branch: AcceptBranch.cases.Current.make({}),
            granularity: "single",
            title: "One",
            body: "",
            turnTitles: [],
          });
          expect(yield* Effect.promise(marks)).not.toBe("");

          yield* dispatch(
            Command.cases.ArchiveSession.make({ sessionId, deleteMergedBranch: false })
          );
          expect(yield* Deferred.await(archived)).toBe(sessionId);
          const model = yield* Effect.flatMap(EventStore, (store) => store.model);
          expect(model.sessions.get(sessionId)?.session.state).toBe("archived");
          expect(yield* Effect.promise(marks)).toBe("");
        }).pipe(Effect.provide(setup(repo, archived)))
      )
    );
  }, 60_000);
});
