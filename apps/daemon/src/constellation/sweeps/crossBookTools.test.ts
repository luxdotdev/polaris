/**
 * The agent tools against `crossBookAccess`: the real store, sessions and tool handlers, with
 * the cross-book read answering a planted sibling record to anyone it does not confine.
 */
import { expect, test } from "bun:test";
import {
  AgentSession,
  DomainEvent,
  NO_OPEN,
  SessionId,
  TurnId,
  VulnerabilityBookKey,
  VulnerabilityBooks,
  VulnerabilityBookSummary,
  VulnerabilityRefused,
  Workspace,
  WorktreeId,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { foldDecision, LEAD, WS } from "../../engine/constellation.testing.ts";
import { unavailableSessions } from "../../mcp/sessions/index.ts";
import { sessionVulnerabilityTools } from "../../mcp/sessions/vulnerabilities.ts";
import { idempotency } from "../../mcp/tools/idempotency.ts";
import { vulnerabilityTools } from "../../mcp/tools/vulnerabilities.ts";
import { EventStore } from "../../store/EventStore.ts";
import { agent, draft, Scenario } from "../../vulnerabilities/decider.testing.ts";
import { AT, fixtureSession, layerAt } from "../../vulnerabilities/service.testing.ts";
import {
  type SeenBooks,
  Vulnerabilities,
  type VulnerabilityRequest,
} from "../../vulnerabilities/service.ts";
import { CrossBookAccess, crossBookAccess } from "./crossBook.ts";
import { loopedReview } from "./loop.testing.ts";
import { graphsOf, ONE, TWO } from "./testing.ts";

const SUB = SessionId.make("pair-one-subagent");

const subagentOf = (id: SessionId, parent: SessionId) =>
  Schema.decodeSync(AgentSession)({
    ...Schema.encodeSync(AgentSession)(fixtureSession(id, WS, "claude", null)),
    subagent: {
      parentSessionId: parent,
      parentTurnId: TurnId.make("t"),
      name: id,
      background: false,
    },
  });

/** Round 1 running: SR-2's pair TWO has recorded a record in its own Worktree's book. */
const planted = (events: ReturnType<typeof loopedReview>["events"], until: number): SeenBooks => {
  const s = new Scenario();

  s.graphs = graphsOf(foldDecision(undefined, events.slice(0, until)));
  s.start(agent(TWO, "claude", "claude-mythos-5-2"));
  s.record(agent(TWO, "claude", "claude-mythos-5-2"), draft("Sibling's unpublished finding"));
  const sweep = [...s.book.sweeps.values()][0]!;

  const key = VulnerabilityBookKey.cases.Worktree.make({
    worktreeId: WorktreeId.make("pair-two-worktree"),
    generation: 1,
    identity: null,
  });

  return {
    book: s.book,
    placements: [...s.book.vulnerabilities.keys()].map((id) => ({
      vulnerabilityId: id,
      home: key,
      alsoIn: [],
    })),
    books: new VulnerabilityBooks({
      books: [
        new VulnerabilityBookSummary({
          key,
          handle: sweep.id,
          state: "live",
          path: null,
          branch: null,
          origin: null,
          removedAt: null,
          open: { ...NO_OPEN, high: 1 },
          records: 1,
          sweeps: 1,
          lastSweepAt: sweep.startedAt,
        }),
      ],
      loops: [],
    }),
  };
};

const confined = new VulnerabilityRefused({
  code: "E-SWEEP-INDEPENDENT",
  message: "This session works alone until its review settles",
  fix: "Read your own checkout.",
});

test("a Subagent under a running pair reads and writes nothing across books; the Lead reaches the same record", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { events, firstDispatch } = loopedReview(2);
      const store = yield* EventStore;
      const service = yield* Vulnerabilities;

      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.WorkspaceRegistered.make({
              workspace: new Workspace({
                id: WS,
                path: `/code/${WS}`,
                name: "Repo",
                isGitRepo: false,
                worktreeRoot: "/tmp",
                hidden: false,
                registeredAt: AT,
              }),
            }),
            ...[LEAD, ONE, TWO].map((id) =>
              DomainEvent.cases.SessionCreated.make({
                session: fixtureSession(id, WS, "codex", null),
              })
            ),
            DomainEvent.cases.SessionCreated.make({ session: subagentOf(SUB, ONE) }),
            ...events.slice(0, firstDispatch),
          ]),
      });

      const seen = planted(events, firstDispatch);
      const sent: Array<VulnerabilityRequest> = [];

      const wrapped: typeof service = {
        ...service,
        seenIn: (sessionId) =>
          Effect.flatMap(store.model, (model) =>
            CrossBookAccess.$is("Confined")(crossBookAccess(model, sessionId))
              ? Effect.fail(confined)
              : Effect.succeed(seen)
          ),
        command: (request) => {
          sent.push(request);

          return service.command(request);
        },
      };

      const as = (sessionId: SessionId) => {
        const tools = vulnerabilityTools(
          { sessionId, ids: idempotency() },
          { ...unavailableSessions, vulnerabilities: sessionVulnerabilityTools(wrapped) }
        );

        return (name: string, input: Readonly<Record<string, Schema.Json>>) =>
          Effect.promise(async () => {
            const result = await tools.find((tool) => tool.name === name)!.call(input);

            return {
              error: result.isError === true,
              text: result.content.map((part) => ("text" in part ? part.text : "")).join("\n"),
            };
          });
      };

      const sub = as(SUB);
      const lead = as(LEAD);

      const subagent = {
        all: yield* sub("vulnerabilities", { checkout: "all" }),
        planted: yield* sub("vulnerabilities", { id: "V-1" }),
        missing: yield* sub("vulnerabilities", { id: "V-77" }),
        sweep: yield* sub("vulnerabilities", { sweep: "S-1" }),
        noSweep: yield* sub("vulnerabilities", { sweep: "S-77" }),
        fix: yield* sub("vulnerability_record", { id: "V-1", fix: { note: "Patched it" } }),
      };

      expect(subagent.all).toMatchObject({ error: true });
      expect(subagent.all.text).toContain("E-SWEEP-INDEPENDENT");
      expect(subagent.planted.text).toBe(subagent.missing.text.replaceAll("V-77", "V-1"));
      expect(subagent.sweep.text).toBe(subagent.noSweep.text.replaceAll("S-77", "S-1"));

      for (const answer of [subagent.planted, subagent.sweep, subagent.fix]) {
        expect(answer.error).toBe(true);
        expect(answer.text).toContain("E-UNKNOWN");
        expect(answer.text).not.toContain("Sibling's unpublished finding");
        expect(answer.text).not.toContain("it is in");
      }

      expect(sent.filter((request) => request.home !== undefined)).toEqual([]);

      const read = yield* lead("vulnerabilities", { id: "V-1" });

      yield* lead("vulnerability_record", { id: "V-1", fix: { note: "Patched it" } });

      expect(read).toMatchObject({ error: false });
      expect(read.text).toContain("Sibling's unpublished finding");
      expect(sent.flatMap((request) => request.home ?? []).map(String)).toEqual(["V-1"]);
    }).pipe(Effect.provide(layerAt(":memory:")))
  ));
