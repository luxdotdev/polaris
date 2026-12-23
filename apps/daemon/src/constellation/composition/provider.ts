import { Effect, Layer } from "effect";
import { ConstellationId, inspecting } from "@polaris/protocol";
import { attachConstellation } from "../../harness/constellation/index.ts";
import { McpBinding } from "../../mcp/binding.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import type { ConstellationCommands } from "../../mcp/tools.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { ReadModel } from "../../store/model.ts";
import type { SessionId } from "@polaris/protocol";
import { ConstellationOwner } from "../runtime.ts";
import { TransferStorage } from "../transfers/storage.ts";
import { workerEnvironment } from "../host.ts";
import { VisualsSettingsStore } from "../../visuals/index.ts";

import { ConstellationHarness, type ConstellationHarnessDelegate } from "./attachments.ts";

/** Any HTTP answer proves the listener; an unknown token is refused with 401, as expected. */
export const probeEndpoint = (
  origin: string,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch
) =>
  Effect.tryPromise(() =>
    request(`${origin}/mcp/${"0".repeat(64)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(2000),
    })
  ).pipe(
    Effect.map(() => true),
    Effect.catch(() => Effect.succeed(false))
  );

const plainBinding = (
  model: ReadModel,
  sessionId: SessionId,
  sessionToolsOnly = false
): ReadonlyArray<McpBinding> => {
  const session = model.sessions.get(sessionId)?.session;

  if (session === undefined || session.state === "archived") return [];

  const fields = {
    sessionId,
    constellationId: ConstellationId.make(crypto.randomUUID()),
    workspaceId: session.workspaceId,
  };

  if (session.subagent !== undefined)
    return [
      McpBinding.cases.Plain.make({ ...fields, sessionToolsOnly: true, polarisSubagent: true }),
    ];

  return [
    McpBinding.cases.Plain.make(sessionToolsOnly ? { ...fields, sessionToolsOnly: true } : fields),
  ];
};

/** The graph's Lead, and its Navigator (ADR 0124), each bound to it. */
const steeringBindings = (
  graph: import("@polaris/protocol").Constellation,
  sessionId: SessionId
): ReadonlyArray<McpBinding> => [
  ...(graph.leadSessionId === sessionId
    ? [McpBinding.cases.Lead.make({ sessionId, constellationId: graph.id })]
    : []),
  ...(graph.navigatorSessionId === sessionId
    ? [
        McpBinding.cases.Navigator.make({
          sessionId,
          constellationId: graph.id,
          workspaceId: graph.workspaceId,
        }),
      ]
    : []),
];

/** An Inspector is bound to the one Inspection still holding its Claim. */
const inspectorBindings = (
  graph: import("@polaris/protocol").Constellation,
  sessionId: SessionId
): ReadonlyArray<McpBinding> =>
  graph.attempts.flatMap((attempt) =>
    attempt.inspection?.sessionId === sessionId && inspecting(attempt)
      ? [
          McpBinding.cases.Inspector.make({
            sessionId,
            constellationId: graph.id,
            attemptId: attempt.id,
            inspectionId: attempt.inspection.id,
          }),
        ]
      : []
  );

export const attachmentProvider = Layer.effectDiscard(
  Effect.gen(function* () {
    const store = yield* EventStore;
    const storage = yield* TransferStorage;
    const owner = yield* ConstellationOwner;
    const tokens = yield* McpTokens;
    const visuals = yield* VisualsSettingsStore;
    let endpoint: { origin: string; commands: ConstellationCommands } | undefined;

    const attach = Effect.fnUntraced(function* (bindings: ReadonlyArray<McpBinding>) {
      const installed = endpoint;
      const { level } = yield* visuals.settings;

      return installed === undefined
        ? []
        : yield* Effect.forEach(bindings, (binding) =>
            attachConstellation(binding, installed.origin, installed.commands, level).pipe(
              Effect.provideService(McpTokens, tokens),
              Effect.orDie
            )
          );
    });

    const delegate: ConstellationHarnessDelegate = {
      install: (origin, commands) =>
        Effect.sync(() => {
          endpoint = { origin, commands };
        }),
      probe: () =>
        endpoint === undefined ? Effect.succeed(false) : probeEndpoint(endpoint.origin),
      open: Effect.fnUntraced(function* (sessionId, _readOnly, roles) {
        const model = yield* store.model;

        if (roles === "plain" || model.sessions.get(sessionId)?.session.subagent !== undefined)
          return {
            constellations: yield* attach(plainBinding(model, sessionId, true)),
            environment: {},
          };

        const bindings: Array<McpBinding> = [];
        let worker: import("@polaris/protocol").Attempt | undefined;

        for (const record of model.constellations.values()) {
          const graph = record.graph;

          if (graph.hostId !== owner || graph.state === "archived" || graph.state === "completed")
            continue;

          if (roles !== "worker") {
            bindings.push(
              ...steeringBindings(graph, sessionId),
              ...inspectorBindings(graph, sessionId)
            );
          }

          const attempt = graph.attempts.findLast(
            (a) =>
              a.sessionId === sessionId &&
              (a.state === "working" || a.state === "blocked" || a.state === "review")
          );

          if (attempt !== undefined) {
            worker = attempt;
            bindings.push(
              McpBinding.cases.Worker.make({
                sessionId,
                constellationId: graph.id,
                attemptId: attempt.id,
              })
            );
          }
        }

        for (const assignment of yield* storage.assignments.pipe(Effect.orDie)) {
          const attempt = assignment.graph.attempts.find((a) => a.id === assignment.attemptId);

          if (
            attempt?.sessionId !== sessionId ||
            (attempt.state !== "working" &&
              attempt.state !== "blocked" &&
              attempt.state !== "review") ||
            assignment.graph.state === "archived"
          )
            continue;
          worker = attempt;
          bindings.push(
            McpBinding.cases.Worker.make({
              sessionId,
              constellationId: assignment.graph.id,
              attemptId: attempt.id,
            })
          );
        }

        if (bindings.length === 0)
          bindings.push(...plainBinding(model, sessionId, roles === "worker"));

        return {
          constellations: yield* attach(bindings),
          environment: worker === undefined ? {} : workerEnvironment(worker),
        };
      }),
    };

    yield* (yield* ConstellationHarness).activate(delegate);
  })
);
