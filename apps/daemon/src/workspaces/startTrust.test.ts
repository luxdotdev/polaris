import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  Actor,
  Command,
  type CommandId,
  HostId,
  LanguageCheckout,
  PairingId,
  PersonId,
  SessionId,
  ShareId,
  type Workspace,
  type WorkspaceOrigin,
} from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { Engine } from "../engine/Engine.ts";
import { cid, engineLayer, fakeRepo, makeFakes, tempDir } from "../engine/testing.ts";
import { HostLanguageEnvironment } from "../languages/composition/environment.ts";
import { registeredCheckout } from "../languages/registeredCheckout.ts";
import {
  createExecutionTrust,
  sharedFileTrustRepository,
  trustDirectory,
} from "../languages/trust/index.ts";
import { EventStore } from "../store/EventStore.ts";
import { WorkspaceStartTrust } from "./startTrust.ts";

const hostId = HostId.make("host-start-trust");

interface Registration {
  readonly origin?: WorkspaceOrigin;
  readonly actor?: Actor;
  readonly agentSessionId?: SessionId;
  readonly commandId?: CommandId;
}

/**
 * A Host with the real Engine and the language services' Trust, as the Daemon composes them:
 * one shared repository under the Daemon's private directory.
 */
const host = <A>(
  body: (h: ReturnType<typeof helpers>) => Effect.Effect<A, unknown, Engine | EventStore>
) => {
  const root = tempDir();
  const daemonRoot = join(root, "daemon");
  mkdirSync(daemonRoot);

  const startTrust = WorkspaceStartTrust.layer.pipe(
    Layer.provide(
      Layer.succeed(HostLanguageEnvironment)({ hostId, root: daemonRoot, platform: null })
    )
  );

  const program = Effect.gen(function* () {
    return yield* body(helpers(root, daemonRoot, yield* Engine, yield* EventStore));
  });

  return Effect.runPromise(
    Effect.scoped(program).pipe(
      Effect.provide(
        engineLayer({ filename: join(root, "state.sqlite"), fakes: makeFakes(), drivers: [] }).pipe(
          Layer.provide(startTrust)
        )
      )
    )
  );
};

const helpers = (
  root: string,
  daemonRoot: string,
  engine: Engine["Service"],
  store: EventStore["Service"]
) => {
  // The Editor's Trust: the language services' own check over the Daemon's one repository.
  const editor = () =>
    createExecutionTrust({
      hostId,
      registry: async (checkout) =>
        registeredCheckout(await Effect.runPromise(store.model), checkout),
      repository: sharedFileTrustRepository(trustDirectory(realpathSync(daemonRoot))),
      authorizeGrant: async () => {},
    });

  const checkout = (workspace: Workspace) =>
    LanguageCheckout.cases.Workspace.make({ workspaceId: workspace.id, path: workspace.path });

  const register = (path: string, registration: Registration = {}) =>
    Effect.gen(function* () {
      const { origin, agentSessionId } = registration;

      const command =
        origin === undefined
          ? Command.cases.RegisterWorkspace.make({ path, name: null })
          : Command.cases.RegisterWorkspace.make({ path, name: null, origin });

      yield* engine.dispatch({
        commandId: registration.commandId ?? cid("register"),
        deviceLabel: "test",
        command,
        actor: registration.actor ?? Actor.cases.Client.make({}),
        agentSessionId,
        agentAuthorized: agentSessionId !== undefined,
      });

      return [...(yield* store.model).workspaces.values()].find((w) => w.path === path)!;
    });

  const trustFiles = () => {
    const directory = trustDirectory(daemonRoot);

    return readdirSync(directory).map((file) => join(directory, file));
  };

  return {
    repo: () => fakeRepo(root),
    /** Breaks every stored Trust record the way a disk or an old Daemon might. */
    breakRecords: (how: "corrupt" | "unreadable") =>
      Effect.sync(() => {
        for (const file of trustFiles()) {
          if (how === "corrupt") writeFileSync(file, "{ not json");
          else chmodSync(file, 0o000);
        }
      }),
    /** A file where the Trust directory goes fails every Trust write; a mode would not on Windows. */
    writable: (on: boolean) =>
      Effect.sync(() =>
        on
          ? rmSync(trustDirectory(daemonRoot))
          : writeFileSync(trustDirectory(daemonRoot), "", { flag: "wx" })
      ),
    register,
    decision: (workspace: Workspace) =>
      Effect.promise(() => editor().inspect(checkout(workspace))).pipe(
        Effect.map(({ trust }) => trust.decision ?? "undecided")
      ),
    decline: (workspace: Workspace) =>
      Effect.tryPromise(() => editor().set(checkout(workspace), false, 0)),
    remove: (workspace: Workspace) =>
      engine.dispatch({
        commandId: cid("remove"),
        deviceLabel: "test",
        command: Command.cases.RemoveWorkspace.make({ workspaceId: workspace.id }),
      }),
  };
};

test.each([
  ["created", "trusted"],
  ["cloned", "trusted"],
  ["existing", "undecided"],
  [undefined, "undecided"],
] as const)("the user's Client registering a %s directory: %s", async (origin, decision) => {
  const found = await host((h) =>
    Effect.flatMap(h.register(h.repo(), origin === undefined ? {} : { origin }), h.decision)
  );

  expect(found).toBe(decision);
});

test.each([
  ["an Agent Session", { agentSessionId: SessionId.make("agent-1") }],
  [
    "an Extension",
    { actor: Actor.cases.Extension.make({ pairingId: PairingId.make("p-1"), name: "Raycast" }) },
  ],
  [
    "a Teammate",
    {
      actor: Actor.cases.Teammate.make({
        shareId: ShareId.make("s-1"),
        personId: PersonId.make("person-1"),
        name: "Ana",
      }),
    },
  ],
] as const)("%s claiming cloned registers the directory untrusted", async (_, who) => {
  const found = await host((h) =>
    Effect.flatMap(h.register(h.repo(), { origin: "cloned", ...who }), h.decision)
  );

  expect(found).toBe("undecided");
});

test("a cloned alias of a declined directory grants nothing, and the decline stands", async () => {
  const found = await host((h) =>
    Effect.gen(function* () {
      const path = h.repo();
      const first = yield* h.register(path);
      yield* h.decline(first);
      const alias = yield* h.register(`${path}/.`, { origin: "cloned" });

      return [yield* h.decision(first), yield* h.decision(alias)];
    })
  );

  expect(found).toEqual(["declined", "undecided"]);
});

test.each(["corrupt", "unreadable"] as const)(
  "a %s earlier record stops a cloned alias from being trusted",
  async (how) => {
    const found = await host((h) =>
      Effect.gen(function* () {
        const path = h.repo();
        yield* h.decline(yield* h.register(path));
        yield* h.breakRecords(how);

        return yield* h.decision(yield* h.register(`${path}/.`, { origin: "cloned" }));
      })
    );

    expect(found).toBe("undecided");
  }
);

test("removing a declined Workspace and registering it again as cloned grants nothing", async () => {
  const found = await host((h) =>
    Effect.gen(function* () {
      const path = h.repo();
      const first = yield* h.register(path);
      yield* h.decline(first);
      yield* h.remove(first);

      return yield* h.decision(yield* h.register(path, { origin: "created" }));
    })
  );

  expect(found).toBe("undecided");
});

test("a retried registration repairs a Trust write that failed", async () => {
  const found = await host((h) =>
    Effect.gen(function* () {
      const path = h.repo();
      const commandId = cid("register");
      yield* h.writable(false);
      // The first write fails; the registration stands, undecided.
      const first = yield* h.register(path, { origin: "cloned", commandId });
      yield* h.writable(true);
      const failed = yield* h.decision(first);
      const retried = yield* h.register(path, { origin: "cloned", commandId });

      return [failed, yield* h.decision(retried)];
    })
  );

  expect(found).toEqual(["undecided", "trusted"]);
});

test("a decline racing a retried registration's Trust is never overwritten", async () => {
  for (let run = 0; run < 10; run++) {
    const found = await host((h) =>
      Effect.gen(function* () {
        const path = h.repo();
        const commandId = cid("register");
        yield* h.writable(false);
        const workspace = yield* h.register(path, { origin: "cloned", commandId });
        yield* h.writable(true);

        const [declined] = yield* Effect.all(
          [Effect.result(h.decline(workspace)), h.register(path, { origin: "cloned", commandId })],
          { concurrency: "unbounded" }
        );

        return [declined._tag, yield* h.decision(workspace)];
      })
    );

    // Whichever write lands first holds; a successful decline is never followed by Trust.
    expect([
      ["Success", "declined"],
      ["Failure", "trusted"],
    ]).toContainEqual([...found]);
  }
});
