import { expect, test } from "bun:test";
import { DomainEvent, Workspace, type SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import { LEAD, WS } from "../../engine/constellation.testing.ts";
import { worktreeIdFor } from "../../engine/decider.ts";
import { sessionVulnerabilityTools } from "../../mcp/sessions/vulnerabilities.ts";
import { EventStore } from "../../store/EventStore.ts";
import { v } from "../../vulnerabilities/decider.testing.ts";
import {
  AT,
  finish,
  fix,
  fixtureSession,
  layerAt,
  record,
  start,
} from "../../vulnerabilities/service.testing.ts";
import { Vulnerabilities } from "../../vulnerabilities/service.ts";
import { loopedReview } from "./loop.testing.ts";
import { ONE, TWO } from "./testing.ts";

const cwd = (id: SessionId) => `/code/worktrees/${id}`;

const worker = (id: SessionId, harness: string) =>
  fixtureSession(id, WS, harness, null, { cwd: cwd(id), worktreeId: worktreeIdFor(cwd(id)) });

test.each([2, 3])(
  "a Round %i Sweep confirms a sibling's earlier record but can't read its in-flight records",
  async (round) => {
    const fixture = loopedReview(round);

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const service = yield* Vulnerabilities;
        const tools = sessionVulnerabilityTools(service);

        const commit = (events: ReadonlyArray<DomainEvent>) =>
          store.commit({ commandId: null, decide: () => Effect.succeed(events) });

        yield* commit([
          DomainEvent.cases.WorkspaceRegistered.make({
            workspace: new Workspace({
              id: WS,
              path: "/code",
              name: "Repo",
              isGitRepo: false,
              worktreeRoot: "/code/worktrees",
              hidden: false,
              registeredAt: AT,
            }),
          }),
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(LEAD, WS, "codex", null, { cwd: "/code", worktreeId: null }),
          }),
          DomainEvent.cases.SessionCreated.make({ session: worker(ONE, "codex") }),
          DomainEvent.cases.SessionCreated.make({ session: worker(TWO, "claude") }),
          ...fixture.events.slice(0, fixture.firstDispatch),
        ]);
        // This unrelated Sweep does not appear in the pair’s book, but takes the first number.
        yield* start(LEAD);
        yield* start(ONE);
        yield* record(ONE, "Round one record");
        yield* fix(ONE, v(1));
        yield* finish(ONE);
        yield* commit(fixture.events.slice(fixture.firstDispatch));

        yield* start(ONE);
        yield* record(ONE, "In-flight record", "src/new.ts");
        yield* start(TWO);
        const prior = yield* tools.book(TWO);

        expect([...prior.book.vulnerabilities.keys()].map(String)).toEqual(["V-1"]);
        expect([...prior.book.sweeps.keys()].map(String)).toEqual(["S-2", "S-4"]);
        expect(yield* finish(TWO, [v(2)]).pipe(Effect.flip)).toMatchObject({ code: "E-UNKNOWN" });
        const done = yield* finish(TWO, [v(1)]);

        expect(done.vulnerabilities.get(v(1))?.status).toBe("fixed");
      }).pipe(Effect.provide(layerAt(":memory:")))
    );
  }
);
