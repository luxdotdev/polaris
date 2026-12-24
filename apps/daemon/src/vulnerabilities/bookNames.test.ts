/** ENG-1779: a Constellation's name reaches an agent through the books only as its author may share it. */
import { expect, test } from "bun:test";
import { DomainEvent, SessionId, Task, VulnerabilityCheckout } from "@polaris/protocol";
import { Effect } from "effect";
import { taskData } from "../constellation/data.ts";
import { ONE } from "../constellation/sweeps/testing.ts";
import { CID, LEAD, WS } from "../engine/constellation.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { commit, run, seeded } from "./runningRound.testing.ts";
import { finish, fixtureSession, record, start } from "./service.testing.ts";
import { Vulnerabilities } from "./service.ts";

const READER = SessionId.make("reader");

/** What `reader` and the user read of the Loop's Constellation; `fenced`: its Lead saw Shared Memory. */
const names = (reader: SessionId, fenced: boolean) =>
  run(
    Effect.gen(function* () {
      const { setup, rest } = seeded(2, false);
      yield* setup;
      yield* commit([
        DomainEvent.cases.SessionCreated.make({
          session: fixtureSession(READER, WS, "claude", null, { cwd: "/code", worktreeId: null }),
        }),
      ]);
      yield* start(ONE);
      yield* record(ONE, "First flaw", "src/one.ts");
      yield* finish(ONE);
      yield* rest;

      const { memoryPrivacy, model } = yield* EventStore;
      const { graph } = (yield* model).constellations.get(CID)!;
      const loop = graph.tasks.find((t) => t.id === graph.loops[0]!.taskId)!;

      yield* commit([
        DomainEvent.cases.TaskEdited.make({
          constellationId: CID,
          revision: graph.revision + 1,
          by: "lead",
          task: new Task({
            ...taskData(loop),
            title: "Titled by the Lead",
            canceled: false,
            revision: 1,
          }),
        }),
      ]);

      if (fenced) {
        memoryPrivacy.bindShares(Effect.succeed([]));
        yield* memoryPrivacy.serialize(memoryPrivacy.recordExposure(LEAD));
      }

      const all = VulnerabilityCheckout.cases.All.make({});
      const service = yield* Vulnerabilities;
      const { books } = yield* service.seenIn(reader, WS, all);
      const user = yield* service.books(WS);

      return {
        name: (yield* model).constellations.get(CID)!.graph.name,
        origins: books.books.flatMap((b) => (b.origin === null ? [] : [b.origin.constellation])),
        loops: books.loops.map((l) => [l.constellation, l.title]),
        user: user.loops.map((l) => [l.constellation, l.title]),
        marked: memoryPrivacy.exposed(reader),
      };
    })
  );

test("another session reads the id, not a fenced Lead's Constellation name or Loop title", async () => {
  const open = await names(READER, false);
  const seen = await names(READER, true);

  expect(open.origins).toEqual([open.name]);
  expect(open.loops).toEqual([[open.name, "Titled by the Lead"]]);

  expect(seen.origins).toEqual([`Constellation ${CID}`]);
  expect(seen.loops).toEqual([[`Constellation ${CID}`, "Private Worker text withheld."]]);
  // The user still reads both, and a read that shows no private text leaves the reader unmarked.
  expect(seen.user).toEqual(open.user);
  expect(seen.marked).toBe(false);
});

test("the Lead that wrote them reads its own names", async () => {
  const own = await names(LEAD, true);

  expect(own.origins).toEqual([own.name]);
  expect(own.loops).toEqual(own.user);
});
