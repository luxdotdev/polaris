import { Database } from "bun:sqlite";
import { type CommandId, DomainEvent, ScheduleTarget, SessionId } from "@polaris/protocol";
import { Effect, Latch } from "effect";
import { fakeEngineParts } from "../engine/testing.ts";
import type { HarnessDriver } from "../harness/HarnessDriver.ts";
import { observeSends } from "./driver.testing.ts";
import { CommitResult, EventStore } from "../store/EventStore.ts";
import {
  cron,
  create,
  registerWorkspace,
  scheduleInput,
  startSession,
  stateFile,
  testClock,
} from "./live.testing.ts";

export const START = "2026-12-10T15:00:00.000Z";

export const DUE = "2026-12-10T16:00:00.000Z";

export const NEXT = "2026-12-10T17:00:00.000Z";

export const AGENT = SessionId.make("s-agent");

const parts = (harness: Parameters<typeof fakeEngineParts>[0]) => {
  const { driver, fakes } = fakeEngineParts(harness);

  return { driver: observeSends(driver), fakes };
};

export const fixture = (harness: Parameters<typeof fakeEngineParts>[0] = "claude") => ({
  ...parts(harness),
  filename: stateFile(),
  clock: testClock(),
});

export type Fixture = ReturnType<typeof fixture>;

export const setTime = (f: Fixture, time: string) => f.clock.setTime(Date.parse(time));

export const withOpen = (f: Fixture, open: HarnessDriver["open"]): Fixture => ({
  ...f,
  driver: { ...f.driver, driver: { ...f.driver.driver, open } },
});

export const sent = (f: Fixture, message: string) =>
  f.driver.sessions.flatMap((s) => s.turns).filter((t) => t.prompt === message).length;

export const ownSchedule = Effect.fnUntraced(function* () {
  const workspaceId = yield* registerWorkspace;
  yield* startSession(workspaceId, AGENT);

  const input = scheduleInput(workspaceId, {
    rule: cron("0 * * * *"),
    target: ScheduleTarget.cases.OwnSession.make({ sessionId: AGENT }),
  });

  yield* create(input, { kind: "agentSession", sessionId: AGENT });

  return input;
});

/** Copies committed SQLite state before returning the ack, without constructing events or receipts. */
export const crashAfter = (
  f: Fixture,
  matches: (events: readonly DomainEvent[], commandId: CommandId | null) => boolean
) => {
  const filename = stateFile();
  let saved = false;
  const copied = Latch.makeUnsafe(false);

  const wrapStore = (store: EventStore["Service"]): EventStore["Service"] => ({
    ...store,
    commit: (options) =>
      store.commit(options).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            if (
              saved ||
              !CommitResult.$is("Committed")(result) ||
              !matches(
                result.envelopes.map((e) => e.event),
                options.commandId
              )
            )
              return;
            using db = new Database(f.filename, { readonly: true });
            db.query("VACUUM INTO ?").run(filename);
            saved = true;
            copied.openUnsafe();
          })
        )
      ),
  });

  return {
    wrapStore,
    copied: copied.await,
    restart: () => {
      if (!saved) throw new Error("the crash boundary was not reached");

      return {
        ...f,
        filename,
        ...parts(f.driver.driver.kind),
      };
    },
  };
};

export const model = Effect.flatMap(EventStore, (store) => store.model);

export const history = Effect.gen(function* () {
  const store = yield* EventStore;

  const rows = yield* store.readEvents({
    after: 0,
    upTo: (yield* store.model).sequence,
    sessionId: null,
    eventTypes: ["ScheduleFired", "ScheduleFailed", "ScheduleSkipped"],
    includeAllStreams: true,
  });

  return rows
    .map((e) => e.event)
    .filter(DomainEvent.isAnyOf(["ScheduleFired", "ScheduleFailed", "ScheduleSkipped"]));
});
