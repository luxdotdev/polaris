import { expect, test } from "bun:test";
import { join } from "node:path";
import { Command, SessionId, SessionPlacement, TurnItem } from "@polaris/protocol";
import { Effect } from "effect";
import { Engine } from "../engine/Engine.ts";
import { cid, fakeRepo, makeFakeDriver, tempDir, waitFor, waitUntil } from "../engine/testing.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { LIVE_TEXT_LIMIT } from "../store/hub.ts";
import { MESSAGE_LIMIT } from "./activity.ts";
import { Asides } from "./service.ts";
import { eventually, run, scripted } from "./testing.ts";

const live = SessionId.make("s-live");

/** A session on the fake Harness whose first Turn started and has written nothing yet. */
const working = Effect.gen(function* () {
  const engine = yield* Engine;

  const dispatch = (command: Command) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" });

  yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
  const registered = yield* waitFor((m) => m.workspaces.size === 1);

  yield* dispatch(
    Command.cases.StartSession.make({
      sessionId: live,
      workspaceId: [...registered.workspaces.keys()][0]!,
      harness: "codex",
      placement: SessionPlacement.cases.InPlace.make({}),
      permissionMode: "supervised",
      model: null,
      effort: null,
      prompt: "Write a story about a lighthouse keeper",
      attachments: [],
    })
  );
  yield* waitFor((m) => m.sessions.get(live)?.session.state === "working");
});

const command = (status: "running" | "completed") =>
  TurnItem.cases.CommandExecution.make({
    id: "cmd-1",
    command: "bun test",
    cwd: "/repo",
    output: "",
    exitCode: status === "running" ? null : 0,
    status,
  });

test("an Aside asked mid-message reads the Turn's text so far and its running command; once they complete or the Turn ends, nothing live is kept", async () => {
  const fake = scripted();
  const driver = makeFakeDriver("codex");

  const seen = await run(
    { runner: fake.runner, filename: join(tempDir(), "state.sqlite"), driver },
    Effect.gen(function* () {
      yield* working;
      const store = yield* EventStore;
      const service = yield* Asides;
      const session = driver.latest(live)!;
      const turnId = session.turns[0]!.turnId;
      session.emit(
        HarnessEvent.TurnStarted({ turnId, prompt: "Write a story about a lighthouse keeper" }),
        HarnessEvent.ItemUpdated({ turnId, item: command("running") }),
        HarnessEvent.ItemDelta({ turnId, itemId: "m1", field: "text", text: "Walter Hale kept " }),
        HarnessEvent.ItemDelta({ turnId, itemId: "m1", field: "text", text: "the lamp for " }),
        // A command's output is not the agent's words.
        HarnessEvent.ItemDelta({ turnId, itemId: "cmd-1", field: "output", text: "3 pass" })
      );
      yield* eventually(store.inFlight(live), (f) => f?.texts.get("m1")?.endsWith("for ") === true);
      yield* fake.release;
      yield* service.ask(live, "What is it doing now?");
      yield* waitUntil(() => fake.calls.length === 1);
      const mid = fake.calls[0]!.job.prompt;

      session.emit(
        HarnessEvent.ItemCompleted({ turnId, item: command("completed") }),
        HarnessEvent.ItemCompleted({
          turnId,
          item: TurnItem.cases.AssistantMessage.make({
            id: "m1",
            text: "Walter Hale kept the lamp.",
          }),
        })
      );

      // Counted as it is read: the store hands out the live maps, which the next Delta fills again.
      const count = Effect.map(store.inFlight(live), (f) =>
        f === null ? null : f.texts.size + f.items.size
      );

      const afterItems = yield* eventually(count, (n) => n === 0);

      session.emit(
        HarnessEvent.ItemDelta({ turnId, itemId: "m2", field: "text", text: "The end" }),
        HarnessEvent.TurnEnded({ turnId, status: "completed", error: null })
      );
      yield* waitFor((m) => m.sessions.get(live)?.session.state === "idle");

      return {
        mid,
        afterItems,
        afterTurn: yield* store.inFlight(live),
      };
    })
  );

  expect(seen.mid).toContain("Turn 1 (in progress)");
  expect(seen.mid).toContain("Assistant: Walter Hale kept the lamp for");
  expect(seen.mid).toContain("- Ran `bun test` (running)");
  expect(seen.mid).not.toContain("3 pass");
  expect(seen.mid).not.toContain("(no activity yet)");
  expect(seen.afterItems).toBe(0);
  expect(seen.afterTurn).toBeNull();
});

test("a long message in flight keeps its newest text, in the store and in the prompt", async () => {
  const fake = scripted();
  const driver = makeFakeDriver("codex");
  const chunk = "x".repeat(1_000);

  const seen = await run(
    { runner: fake.runner, filename: join(tempDir(), "state.sqlite"), driver },
    Effect.gen(function* () {
      yield* working;
      const store = yield* EventStore;
      const session = driver.latest(live)!;
      const turnId = session.turns[0]!.turnId;

      session.emit(
        HarnessEvent.TurnStarted({ turnId, prompt: "Write" }),
        HarnessEvent.ItemDelta({ turnId, itemId: "m1", field: "text", text: "THE-START " }),
        ...Array.from({ length: 40 }, () =>
          HarnessEvent.ItemDelta({ turnId, itemId: "m1", field: "text", text: chunk })
        ),
        HarnessEvent.ItemDelta({ turnId, itemId: "m1", field: "text", text: " THE-NEWEST" })
      );

      const flight = yield* eventually(
        store.inFlight(live),
        (f) => f?.texts.get("m1")?.endsWith("THE-NEWEST") === true
      );

      yield* fake.release;
      yield* (yield* Asides).ask(live, "Where is it?");
      yield* waitUntil(() => fake.calls.length === 1);

      return { kept: flight?.texts.get("m1")?.length ?? 0, prompt: fake.calls[0]!.job.prompt };
    })
  );

  expect(seen.kept).toBeLessThanOrEqual(LIVE_TEXT_LIMIT * 2);
  expect(seen.prompt).toContain("THE-NEWEST");
  expect(seen.prompt).not.toContain("THE-START");
  expect(seen.prompt.length).toBeLessThan(MESSAGE_LIMIT + 3_000);
});
