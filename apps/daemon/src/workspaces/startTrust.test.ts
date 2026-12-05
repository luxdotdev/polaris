import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  Actor,
  Command,
  HostId,
  LanguageCheckout,
  PairingId,
  PersonId,
  SessionId,
  ShareId,
  type WorkspaceOrigin,
} from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { Engine } from "../engine/Engine.ts";
import { cid, engineLayer, fakeRepo, makeFakes, tempDir } from "../engine/testing.ts";
import { HostLanguageEnvironment } from "../languages/composition/environment.ts";
import { registeredCheckout } from "../languages/registeredCheckout.ts";
import {
  createExecutionTrust,
  createFileTrustRepository,
  trustDirectory,
} from "../languages/trust/index.ts";
import { EventStore } from "../store/EventStore.ts";
import { WorkspaceStartTrust } from "./startTrust.ts";

const hostId = HostId.make("host-start-trust");

interface Registration {
  readonly origin: WorkspaceOrigin | undefined;
  readonly actor?: Actor;
  readonly agentSessionId?: SessionId;
}

/** Registers a fresh repository through the real Engine; the language services' own Trust check reads it. */
const trustedAfter = (registration: Registration) => {
  const root = tempDir();
  const daemonRoot = join(root, "daemon");
  mkdirSync(daemonRoot);

  const program = Effect.gen(function* () {
    const engine = yield* Engine;
    const store = yield* EventStore;
    const path = fakeRepo(root);

    const { origin, agentSessionId } = registration;

    const command =
      origin === undefined
        ? Command.cases.RegisterWorkspace.make({ path, name: null })
        : Command.cases.RegisterWorkspace.make({ path, name: null, origin });

    yield* engine.dispatch({
      commandId: cid("register"),
      deviceLabel: "test",
      command,
      actor: registration.actor ?? Actor.cases.Client.make({}),
      agentSessionId,
      agentAuthorized: agentSessionId !== undefined,
    });
    const model = yield* store.model;
    const workspace = [...model.workspaces.values()].find((w) => w.path === path);

    expect(workspace).not.toBeUndefined();

    const trust = createExecutionTrust({
      hostId,
      registry: async (checkout) =>
        registeredCheckout(await Effect.runPromise(store.model), checkout),
      repository: createFileTrustRepository(trustDirectory(daemonRoot)),
      authorizeGrant: async () => {},
    });

    const inspected = yield* Effect.promise(() =>
      trust.inspect(LanguageCheckout.cases.Workspace.make({ workspaceId: workspace!.id, path }))
    );

    return inspected.trust.trusted;
  });

  const startTrust = WorkspaceStartTrust.layer.pipe(
    Layer.provide(
      Layer.succeed(HostLanguageEnvironment)({ hostId, root: daemonRoot, platform: null })
    )
  );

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

test.each([
  ["created", true],
  ["cloned", true],
  ["existing", false],
  [undefined, false],
] as const)(
  "the user's Client registering a %s directory: trusted is %p",
  async (origin, trusted) => {
    expect(await trustedAfter({ origin })).toBe(trusted);
  }
);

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
  expect(await trustedAfter({ origin: "cloned", ...who })).toBe(false);
});
