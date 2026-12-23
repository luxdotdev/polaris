// Real loopback HTTP through the real send engine, Origin Approvals and EventStore (ADR 0098).
import { expect, test } from "bun:test";
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ApprovalDecision, ConstellationId, WorkspaceId, type RequestId } from "@polaris/protocol";
import { Effect, Fiber, Layer, Queue, type Scope, Stream } from "effect";
import { started } from "../data/approvals.testing.ts";
import { decideSession } from "../engine/session.ts";
import { FileSearch, FileSearchLive } from "../files/FileSearch.ts";
import type { FileChange } from "../files/search/types.ts";
import { McpBinding } from "../mcp/binding.ts";
import { mcpHttp } from "../mcp/http.ts";
import { fakeCommands } from "../mcp/testing.ts";
import { McpTokens } from "../mcp/tokens.ts";
import { nodeOwner, runWithSends, sessionId, tunnelOwner } from "../mcp/tools/requests.testing.ts";
import {
  OriginApprovals,
  registerOriginGate,
  type OwnerLookup,
} from "../requests/approvals/index.ts";
import { withServer } from "../requests/sends.testing.ts";
import { RequestSends } from "../requests/sendsService.ts";
import { EventStore } from "../store/EventStore.ts";
import { withTraceFixture, type TraceFixture } from "../traces/testing.ts";
import { writeFixture } from "./fixtures.testing.ts";
import { sessionExposureTools } from "./agent.ts";
import { exposureLayer } from "./layer.ts";
import { childCounts, resetChildPeak } from "./scan/extractor.ts";
import { runningScans } from "./scan/index.ts";
import { Exposure } from "./service.ts";

const turn = started.turns[0]!.id;

const binding = McpBinding.cases.Plain.make({
  sessionId,
  constellationId: ConstellationId.make("c-exposure"),
  workspaceId: WorkspaceId.make("workspace"),
});

const SERVER = `import express from "express";
const app = express();
app.get("/health", (req, res) => res.send("ok"));
app.get("/me", requireAuth, (req, res) => res.json(req.user));
app.get("/account", (req, res) => res.redirect("/login"));
app.post("/orders", requireAuth, (req, res) => res.json({}));
`;

interface Hit {
  readonly method: string;
  readonly path: string;
  readonly credentials: boolean;
}

/** An app that answers like the code above, and remembers every request it got. */
const app = (hits: Array<Hit>) => (request: Request) => {
  const { pathname } = new URL(request.url);
  hits.push({
    method: request.method,
    path: pathname,
    credentials: request.headers.has("authorization") || request.headers.has("cookie"),
  });

  if (pathname === "/health") return new Response("ok");

  if (pathname === "/me") return new Response(null, { status: 401 });

  if (pathname === "/account")
    return new Response(null, { status: 302, headers: { location: "/login" } });

  return new Response(null, { status: 404 });
};

/** The Requests environment whose `api.origin` points at the test server. */
const ENV = "test";

const checkout = (fixture: TraceFixture, origin: string) =>
  writeFixture(fixture.root, {
    "package.json": JSON.stringify({ name: "api", dependencies: { express: "5" } }),
    "src/server.ts": SERVER,
    "http-client.env.json": JSON.stringify({ [ENV]: { "api.origin": origin } }),
    ".gitignore": "http-client.private.env.json\n",
  });

const run = (
  fixture: TraceFixture,
  owners: OwnerLookup,
  program: Effect.Effect<
    void,
    unknown,
    Exposure | EventStore | RequestSends | OriginApprovals | Scope.Scope
  >,
  {
    gate = true,
    settleMs = 50,
    search = FileSearchLive(),
  }: {
    readonly gate?: boolean;
    readonly settleMs?: number;
    readonly search?: Layer.Layer<FileSearch>;
  } = {}
) =>
  runWithSends(
    fixture,
    owners,
    Effect.gen(function* () {
      if (gate) yield* registerOriginGate;
      yield* program;
    }).pipe(Effect.provide(exposureLayer({ settleMs }).pipe(Layer.provide(search))))
  );

const outcomes = (service: {
  routes: ReadonlyArray<{
    method: string;
    path: string;
    probe: { outcome: string; status: number | null } | null;
  }>;
}) =>
  service.routes.map((route) => [
    route.method,
    route.path,
    route.probe?.outcome,
    route.probe?.status ?? null,
  ]);

const allow = (requestId: RequestId) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    yield* store.commit({
      commandId: null,
      decide: (model) =>
        Effect.succeed(
          decideSession(model.sessions.get(sessionId), {
            type: "approval.respond",
            requestId,
            decision: ApprovalDecision.cases.Allow.make({ remember: true, originScope: "reads" }),
            resolvedBy: "test",
          }).events
        ),
    });
  });

test("the view's probe of a Local Origin sends one unauthenticated GET per read route, through Requests", () =>
  withTraceFixture((fixture) => {
    const hits: Array<Hit> = [];

    return withServer(app(hits), (base) => {
      checkout(fixture, base);

      return run(
        fixture,
        nodeOwner,
        Effect.gen(function* () {
          const exposure = yield* Exposure;

          const { service, approval } = yield* exposure.probe(
            fixture.root,
            ".",
            { kind: "user", sessionId },
            ENV
          );

          expect(approval).toBeNull();
          expect(outcomes(service)).toEqual([
            ["GET", "/account", "sign-in", 302],
            ["GET", "/health", "open", 200],
            ["GET", "/me", "sign-in", 401],
            ["POST", "/orders", "skipped", null],
          ]);
          expect(hits.map((hit) => `${hit.method} ${hit.path}`).sort()).toEqual([
            "GET /account",
            "GET /health",
            "GET /me",
          ]);
          expect(hits.some((hit) => hit.credentials)).toBe(false);

          const log = yield* (yield* RequestSends).page(fixture.root);
          expect(log.sends.map((send) => send.by.kind)).toEqual(["user", "user", "user"]);
          expect(new Set(log.sends.map((send) => send.id))).toEqual(
            new Set(service.routes.flatMap((route) => route.probe?.sendId ?? []))
          );
        })
      );
    });
  }));

test("the view's probe of a Remote Origin sends without asking, as any Send the user makes", () =>
  withTraceFixture((fixture) => {
    const hits: Array<Hit> = [];

    return withServer(app(hits), (base) => {
      checkout(fixture, base);

      return run(
        fixture,
        tunnelOwner,
        Effect.gen(function* () {
          const exposure = yield* Exposure;

          const viewed = yield* exposure.probe(fixture.root, ".", { kind: "user", sessionId }, ENV);

          expect(viewed.approval).toBeNull();
          expect(outcomes(viewed.service).slice(0, 3)).toEqual([
            ["GET", "/account", "sign-in", 302],
            ["GET", "/health", "open", 200],
            ["GET", "/me", "sign-in", 401],
          ]);
          expect(hits).toHaveLength(3);
          expect((yield* (yield* EventStore).model).sessions.get(sessionId)!.pending.size).toBe(0);
          expect(
            (yield* (yield* RequestSends).page(fixture.root)).sends.map((send) => send.by.kind)
          ).toEqual(["user", "user", "user"]);
        })
      );
    });
  }));

test("an agent's probe of a Remote Origin waits on an Origin Approval and sends nothing until it's allowed", () =>
  withTraceFixture((fixture) => {
    const hits: Array<Hit> = [];

    return withServer(app(hits), (base) => {
      checkout(fixture, base);

      return run(
        fixture,
        tunnelOwner,
        Effect.gen(function* () {
          const exposure = yield* Exposure;
          const sends = yield* RequestSends;

          const asked = yield* exposure.probe(
            fixture.root,
            ".",
            { kind: "agent", sessionId, turn, grant: null },
            ENV
          );

          expect(asked.approval?.origin).toBe(base);
          expect(asked.service.routes.map((route) => route.probe?.outcome)).toEqual([
            "awaiting-approval",
            "awaiting-approval",
            "awaiting-approval",
            "skipped",
          ]);

          const cards = [
            ...(yield* (yield* EventStore).model).sessions.get(sessionId)!.pending.values(),
          ];

          expect(cards.map((card) => card.origin?.origin)).toEqual([base]);
          expect(hits).toEqual([]);
          expect((yield* sends.page(fixture.root)).sends).toEqual([]);

          yield* allow(asked.approval!.approvalId);

          const approved = yield* exposure.probe(
            fixture.root,
            ".",
            { kind: "agent", sessionId, turn, grant: asked.approval!.approvalId },
            ENV
          );

          expect(approved.approval).toBeNull();
          expect(outcomes(approved.service).slice(0, 3)).toEqual([
            ["GET", "/account", "sign-in", 302],
            ["GET", "/health", "open", 200],
            ["GET", "/me", "sign-in", 401],
          ]);
          expect(hits).toHaveLength(3);
          expect((yield* sends.page(fixture.root)).sends.map((send) => send.by.kind)).toEqual([
            "agent",
            "agent",
            "agent",
          ]);
        })
      );
    });
  }));

test("the exposure tool's probe waits for the user's answer, then probes in the same call", () =>
  withTraceFixture((fixture) => {
    const hits: Array<Hit> = [];

    return withServer(app(hits), (base) => {
      checkout(fixture, base);

      return run(
        fixture,
        tunnelOwner,
        Effect.gen(function* () {
          const store = yield* EventStore;
          const tools = sessionExposureTools(store, yield* Exposure, yield* OriginApprovals);
          const call = yield* Effect.forkScoped(tools.probe(sessionId, ".", ENV));

          const card = yield* Effect.promise(() =>
            waitForValue(async () =>
              Effect.runPromise(
                Effect.map(
                  store.model,
                  (model) => [...model.sessions.get(sessionId)!.pending.keys()][0]
                )
              )
            )
          );

          expect(hits).toEqual([]);
          yield* allow(card);
          const answer = yield* Fiber.join(call);

          expect(answer.kind).toBe("probed");
          expect(answer.kind === "probed" ? outcomes(answer.result.service)[1] : undefined).toEqual(
            ["GET", "/health", "open", 200]
          );
        })
      );
    });
  }));

test("the feed sends the snapshot, then again after a probe, a new route and a new origin", () =>
  withTraceFixture((fixture) => {
    const hits: Array<Hit> = [];

    return withServer(app(hits), (base) => {
      checkout(fixture, base);

      return run(
        fixture,
        nodeOwner,
        Effect.gen(function* () {
          const exposure = yield* Exposure;
          const seen: Array<ReadonlyArray<string>> = [];

          const feed = yield* exposure.watch(fixture.root, ENV).pipe(
            Stream.map((snapshot) => [
              `origin ${snapshot.services[0]!.origin}`,
              ...snapshot.services[0]!.routes.map(
                (route) => `${route.method} ${route.path} ${route.probe?.outcome ?? "-"}`
              ),
            ]),
            Stream.tap((routes) => Effect.sync(() => seen.push(routes))),
            Stream.take(4),
            Stream.runDrain,
            Effect.forkScoped
          );

          yield* Effect.promise(() => waitFor(() => seen.length === 1));
          yield* exposure.probe(fixture.root, ".", { kind: "user", sessionId }, ENV);
          yield* Effect.promise(() => waitFor(() => seen.length === 2));
          writeFileSync(
            join(fixture.root, "src/server.ts"),
            `${SERVER}app.get("/status", (req, res) => res.send("up"));\n`
          );
          yield* Effect.promise(() => waitFor(() => seen.length === 3));
          // The private env file is gitignored, as it usually is; its value wins over the shared one.
          writeFileSync(
            join(fixture.root, "http-client.private.env.json"),
            JSON.stringify({ [ENV]: { "api.origin": "http://127.0.0.1:9" } })
          );
          yield* Fiber.join(feed);

          expect(seen[0]).toContain("GET /health -");
          expect(seen[1]).toContain("GET /health open");
          expect(seen[2]).toContain("GET /status -");
          expect(seen[3]).toContain("origin http://127.0.0.1:9");
          // The probe was of the old origin, so the new one reads as never probed.
          expect(seen[3]).toContain("GET /health -");
        })
      );
    });
  }));

test("the Daemon's MCP server gates the exposure tool: a Remote Origin waits on the user before any probe", () =>
  withTraceFixture((fixture) => {
    const hits: Array<Hit> = [];

    return withServer(app(hits), (base) => {
      checkout(fixture, base);

      return run(
        fixture,
        tunnelOwner,
        Effect.gen(function* () {
          const store = yield* EventStore;
          const { origin } = yield* mcpHttp(fakeCommands().commands);
          const token = yield* (yield* McpTokens).issue(binding);
          const client = new Client({ name: "exposure-test", version: "1" });
          yield* Effect.addFinalizer(() => Effect.promise(() => client.close()));

          yield* Effect.promise(() =>
            // SAFETY: the SDK's optional sessionId differs only under exactOptionalPropertyTypes.
            client.connect(
              new StreamableHTTPClientTransport(new URL(`${origin}/mcp/${token}`)) as Transport
            )
          );

          const call = yield* Effect.forkScoped(
            Effect.promise(() =>
              client.callTool({
                name: "exposure",
                arguments: { service: ".", probe: true, environment: ENV },
              })
            )
          );

          const card = yield* Effect.promise(() =>
            waitForValue(async () =>
              Effect.runPromise(
                Effect.map(
                  store.model,
                  (model) => [...model.sessions.get(sessionId)!.pending.keys()][0]
                )
              )
            )
          );

          expect(hits).toEqual([]);
          yield* allow(card);
          const answer = JSON.stringify(yield* Fiber.join(call));

          expect(answer).toContain("GET /health · public");
          expect(answer).toContain("probe open 200");
          // A probe Send still at the gate when the user answered may go out too, so paths, not count.
          expect([...new Set(hits.map((hit) => hit.path))].sort()).toEqual([
            "/account",
            "/health",
            "/me",
          ]);
        }).pipe(Effect.provide(McpTokens.layer(join(fixture.root, "tokens.sqlite")))),
        { gate: false }
      );
    });
  }));

test("a watch still holding the old origin doesn't erase the new origin's probe", () =>
  withTraceFixture((fixture) => {
    const hits: Array<Hit> = [];

    return withServer(app(hits), (base) => {
      checkout(fixture, "http://127.0.0.1:9");

      return run(
        fixture,
        nodeOwner,
        Effect.gen(function* () {
          const exposure = yield* Exposure;
          const seen: Array<string> = [];

          const feed = yield* exposure.watch(fixture.root, ENV).pipe(
            Stream.map((snapshot) => {
              const [service] = snapshot.services;
              const health = service?.routes.find((route) => route.path === "/health");

              return `${service?.origin} ${health?.probe?.outcome ?? "-"}`;
            }),
            Stream.tap((line) => Effect.sync(() => seen.push(line))),
            Stream.takeUntil((line) => line === `${base} open`),
            Stream.runDrain,
            Effect.forkScoped
          );

          yield* Effect.promise(() => waitFor(() => seen.length === 1));

          const moveOrigin = () =>
            writeFileSync(
              join(fixture.root, "http-client.env.json"),
              JSON.stringify({ [ENV]: { "api.origin": base } })
            );

          moveOrigin();
          // The watch rescans only after its 1 s settle, so it renders this probe with the old scan.
          yield* exposure.probe(fixture.root, ".", { kind: "user", sessionId }, ENV);

          // The feed misses a change macOS drops as its watch opens: write again, past the settle.
          for (let turn = 1; seen.at(-1) !== `${base} open`; turn++) {
            if (turn % 100 === 0) moveOrigin();
            yield* Effect.sleep("20 millis");
          }

          yield* Fiber.join(feed);

          expect(seen[0]).toBe("http://127.0.0.1:9 -");
          expect(seen.at(-1)).toBe(`${base} open`);
        }),
        { settleMs: 1_000 }
      );
    });
  }));

for (const source of ["tree", "root folder"] as const)
  test(`a change the ${source} watch reports only as the checkout's root is scanned (ENG-1748)`, () =>
    withTraceFixture((fixture) => {
      checkout(fixture, "http://localhost:4000");
      const root = realpathSync(fixture.root);
      const tree = Effect.runSync(Queue.unbounded<ReadonlyArray<FileChange>>());

      // A tree watch that says only what the test tells it to.
      const search = Layer.succeed(FileSearch, {
        searchPaths: () => Effect.succeed([]),
        grep: () => Effect.succeed([]),
        watchIndexedFile: () => Effect.void,
        watch: () => Stream.fromQueue(tree),
        backendOf: () => Effect.succeed(null),
      });

      return run(
        fixture,
        nodeOwner,
        Effect.gen(function* () {
          const exposure = yield* Exposure;
          const seen: Array<ReadonlyArray<string>> = [];

          yield* exposure.watch(fixture.root, ENV).pipe(
            Stream.runForEach((snapshot) =>
              Effect.sync(() => seen.push(snapshot.services[0]!.routes.map((route) => route.path)))
            ),
            Effect.forkScoped
          );
          yield* Effect.promise(() => waitFor(() => seen.length === 1));
          // No watch covers src/: only a report naming the root can say it changed.
          writeFileSync(
            join(fixture.root, "src/server.ts"),
            `${SERVER}app.get("/status", (req, res) => res.send("up"));\n`
          );

          // A root folder write is reported as the folder once it settles; the tree says so itself.
          for (let turn = 0; seen.length === 1; turn++) {
            if (turn % 50 === 0) {
              if (source === "tree") yield* Queue.offer(tree, [{ path: root, kind: "modified" }]);
              else writeFileSync(join(fixture.root, "notes.txt"), String(turn));
            }

            yield* Effect.sleep("20 millis");
          }

          expect(seen.at(-1)).toContain("/status");
        }),
        { search }
      );
    }));

const waitFor = async (ready: () => boolean) => {
  while (!ready()) await Bun.sleep(10);
};

const waitForValue = async <A>(read: () => Promise<A | undefined>): Promise<A> => {
  for (;;) {
    const value = await read();

    if (value !== undefined) return value;

    await Bun.sleep(10);
  }
};

test("concurrent snapshots scan one at a time, so the Daemon runs at most one extraction child", () =>
  withTraceFixture((fixture) => {
    checkout(fixture, "http://localhost:4000");
    resetChildPeak();

    return run(
      fixture,
      nodeOwner,
      Effect.gen(function* () {
        const exposure = yield* Exposure;

        const snapshots = yield* Effect.all(
          Array.from({ length: 3 }, () => exposure.snapshot(fixture.root, ENV)),
          { concurrency: "unbounded" }
        );

        expect(snapshots.map((snapshot) => snapshot.services.length)).toEqual([1, 1, 1]);
        expect(childCounts()).toEqual({ live: 0, peak: 1 });
      })
    );
  }));

test("an abandoned snapshot kills its extraction child before releasing the scan", () =>
  withTraceFixture((fixture) => {
    checkout(fixture, "http://localhost:4000");

    return run(
      fixture,
      nodeOwner,
      Effect.gen(function* () {
        const exposure = yield* Exposure;
        const scanning = yield* Effect.forkChild(exposure.snapshot(fixture.root, ENV));

        while (childCounts().live === 0) yield* Effect.sleep("5 millis");

        expect(childCounts().live).toBe(1);
        yield* Fiber.interrupt(scanning);
        expect(childCounts().live).toBe(0);
      })
    );
  }));

test("an interrupted scan holds its permit until it has stopped, even mid-listing", () =>
  withTraceFixture((fixture) => {
    checkout(fixture, "http://localhost:4000");
    writeFixture(
      fixture.root,
      Object.fromEntries(Array.from({ length: 3_000 }, (_, at) => [`deep/d${at}/x.txt`, "x"]))
    );

    return run(
      fixture,
      nodeOwner,
      Effect.gen(function* () {
        const exposure = yield* Exposure;
        const scanning = yield* Effect.forkChild(exposure.snapshot(fixture.root, ENV));

        while (runningScans() === 0) yield* Effect.sleep("1 millis");

        expect(runningScans()).toBe(1);
        yield* Fiber.interrupt(scanning);
        expect(runningScans()).toBe(0);
      })
    );
  }));
