import { expect, test } from "bun:test";
import { join } from "node:path";
import { CommandId, ConstellationEvent, SetConstellationStateAction } from "@polaris/protocol";
import { Effect } from "effect";
import { C, CID, HOST, LEAD } from "../engine/constellation.testing.ts";
import { Constellations } from "./service.ts";
import { EventStore } from "../store/EventStore.ts";
import { observeWorkerHost, recoverWorkingAttempts, RECOVERY_PROMPT } from "./recovery.ts";
import { setup, world, WORKER, STANDALONE, send, signal } from "./delivery/testing.ts";

import { recoveryCandidates, recoverSession } from "../engine/recovery.constellation.ts";

const recovery = Effect.fnUntraced(function* (sessionId: typeof WORKER = WORKER) {
  const model = yield* (yield* EventStore).model;

  const proof = [...model.constellations.values()]
    .flatMap((r) => [...r.interruptions.values()])
    .find((p) => model.sessions.get(sessionId)?.turns.at(-1)?.id === p.turnId);

  return { sessionId, interruptionId: proof?.interruptionId ?? "no-proof" };
});

const recover = Effect.fnUntraced(function* (sessionId: typeof WORKER, at: string) {
  const store = yield* EventStore;
  yield* recoverSession({ store }, sessionId, "restart", at);
});

const commitStop = Effect.fnUntraced(function* (sessionId: typeof WORKER) {
  yield* send(sessionId);
  const at = new Date().toISOString();
  yield* signal(sessionId, { type: "turn.interrupt", force: false, at });
  const model = yield* (yield* EventStore).model;

  expect(model.sessions.get(sessionId)?.turns.at(-1)?.interruptRequestedAt).toBe(at);
});

test.each([
  ["delegated", WORKER],
  ["standalone", STANDALONE],
] as const)("%s recovery does not Continue a Turn with a committed Stop", async (_, sessionId) => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      yield* commitStop(sessionId);
      yield* recover(sessionId, new Date().toISOString());
      const store = yield* EventStore;
      const model = yield* store.model;

      yield* recoverWorkingAttempts(w.runtime, recoveryCandidates(model)).pipe(
        Effect.provideService(importOwner, HOST)
      );
      expect(w.turns).toHaveLength(0);
      expect(model.sessions.get(sessionId)?.turns.at(-1)?.status).toBe("interrupted");
      expect(model.sessions.get(sessionId)?.session.state).toBe("needs-you");
      expect(
        [...model.constellations.get(CID)!.interruptions.values()].map((proof) => proof.eligible)
      ).toEqual(sessionId === WORKER ? [false] : []);
    })
  );
});

test("a persisted eligible interruption cannot override a committed Stop", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      yield* commitStop(WORKER);
      const store = yield* EventStore;

      const legacy = {
        ...store,
        commit: ((options) =>
          store.commit({
            ...options,
            decide: (model) =>
              Effect.map(options.decide(model), (events) =>
                events.map((event) =>
                  ConstellationEvent.guards.AttemptInterrupted(event)
                    ? ConstellationEvent.cases.AttemptInterrupted.make({ ...event, eligible: true })
                    : event
                )
              ),
          })) satisfies typeof store.commit,
      };

      yield* recoverSession({ store: legacy }, WORKER, "restart", new Date().toISOString());
      const model = yield* store.model;

      expect(
        [...model.constellations.get(CID)!.interruptions.values()].map((proof) => proof.eligible)
      ).toEqual([true]);
      expect(recoveryCandidates(model)).toEqual([]);
      yield* recoverWorkingAttempts(w.runtime, [yield* recovery()]).pipe(
        Effect.provideService(importOwner, HOST)
      );
      expect(w.turns).toHaveLength(0);
      expect((yield* store.model).sessions.get(WORKER)?.turns.at(-1)?.status).toBe("interrupted");
    })
  );
});

test("the owner's pause preserves the interrupted Turn and its one automatic Continue", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      yield* send(WORKER);
      const graphs = yield* Constellations;

      const set = (action: SetConstellationStateAction) =>
        graphs.command(
          { kind: "user" },
          CommandId.make(`recovery-${action._tag}`),
          C.SetState.make({ constellationId: CID, action })
        );

      yield* set(SetConstellationStateAction.cases.Pause.make({}));
      yield* recover(WORKER, new Date().toISOString());
      const store = yield* EventStore;
      const candidates = recoveryCandidates(yield* store.model);

      const run = recoverWorkingAttempts(w.runtime, candidates).pipe(
        Effect.provideService(importOwner, HOST)
      );

      yield* run;
      expect(w.turns).toHaveLength(0);
      const held = yield* store.model;
      expect(held.sessions.get(WORKER)?.turns.at(-1)?.status).toBe("interrupted");
      expect(held.constellations.get(CID)!.graph.attempts[0]!.state).toBe("working");
      expect(held.constellations.get(CID)!.recoveries.size).toBe(0);
      expect(candidates).toHaveLength(1);

      yield* set(SetConstellationStateAction.cases.Resume.make({}));
      yield* run;
      yield* run;
      expect(w.prompts).toEqual([RECOVERY_PROMPT]);
      expect((yield* store.model).constellations.get(CID)!.recoveries.size).toBe(1);
    })
  );
});

test("resources resume first, then one delegated Continue; Lead and standalone Sessions remain Needs You", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* setup();

      for (const id of [LEAD, WORKER, STANDALONE]) {
        yield* send(id);
        yield* recover(id, "2026-10-02T01:00:00.000Z");
      }

      let resumed = false;

      const runtime = {
        ...w.runtime,
        resumeWorking: () =>
          Effect.sync(() => {
            resumed = true;
            expect(w.turns).toHaveLength(0);
          }),
      };

      yield* recoverWorkingAttempts(runtime, [
        yield* recovery(),
        yield* recovery(LEAD),
        yield* recovery(STANDALONE),
      ]).pipe(Effect.provideService(importOwner, HOST));
      expect(resumed).toBe(true);
      expect(w.turns).toHaveLength(1);
      expect(w.prompts[0]).toBe(RECOVERY_PROMPT);
      // The continued Turn retains its original record; the Harness receives the recovery instruction.
      const store = yield* EventStore;
      expect((yield* store.model).constellations.get(CID)!.recoveries.size).toBe(1);
      expect((yield* store.model).sessions.get(LEAD)!.session.state).toBe("needs-you");
      expect((yield* store.model).sessions.get(STANDALONE)!.session.state).toBe("needs-you");
      yield* recoverWorkingAttempts(w.runtime, [yield* recovery()]).pipe(
        Effect.provideService(importOwner, HOST)
      );
      expect(w.turns).toHaveLength(1);
      yield* recover(WORKER, "2026-10-02T02:00:00.000Z");
      yield* recoverWorkingAttempts(w.runtime, [yield* recovery()]).pipe(
        Effect.provideService(importOwner, HOST)
      );
      expect(w.turns).toHaveLength(1);
      expect((yield* store.model).sessions.get(WORKER)!.session.state).toBe("needs-you");
    })
  );
});

import { ConstellationOwner as importOwner } from "./runtime.ts";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";

test("stale is durable through restart, never advances Attempt revision or mechanically settles, and clears on return", async () => {
  const directory = newTempDir("polaris-l-stale-");
  const file = join(directory, "state.sqlite");

  try {
    const w = world(file);
    await w.run(
      Effect.gen(function* () {
        yield* setup();
        yield* observeWorkerHost(HOST, true).pipe(Effect.provideService(importOwner, HOST));
        yield* observeWorkerHost(HOST, true).pipe(Effect.provideService(importOwner, HOST));
        const record = (yield* (yield* EventStore).model).constellations.get(CID)!;
        expect(record.stale.size).toBe(1);
        expect(record.graph.attempts[0]!.revision).toBe(0);
        expect(record.graph.attempts[0]!.state).toBe("working");
        yield* send(WORKER);
        yield* recover(WORKER, "2026-10-02T01:00:00.000Z");
        yield* recoverWorkingAttempts(w.runtime, [yield* recovery()]).pipe(
          Effect.provideService(importOwner, HOST)
        );
        expect(w.turns).toHaveLength(0);
      })
    );
    await world(file).run(
      Effect.gen(function* () {
        const store = yield* EventStore;
        expect((yield* store.model).constellations.get(CID)!.stale.size).toBe(1);
        yield* observeWorkerHost(HOST, false).pipe(Effect.provideService(importOwner, HOST));
        yield* observeWorkerHost(HOST, false).pipe(Effect.provideService(importOwner, HOST));
        expect((yield* store.model).constellations.get(CID)!.stale.size).toBe(0);
        expect((yield* store.model).constellations.get(CID)!.graph.attempts[0]!.state).toBe(
          "working"
        );
      })
    );
  } finally {
    removeTempDir(directory);
  }
});
