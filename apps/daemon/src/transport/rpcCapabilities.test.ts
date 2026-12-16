import { expect, test } from "bun:test";
import {
  type Capability,
  DaemonRpcs,
  LANGUAGE_RPC_CAPABILITIES,
  RPC_CAPABILITIES,
  rpcAllowed,
  LessonId,
  LessonRevision,
  SHARED_MEMORY_CAPABILITY,
  type SharedMemoryError,
  SharedMemoryRpcs,
  Unsupported,
  WEB_APP_ACCESS_CAPABILITY,
} from "@polaris/protocol";
import { Effect } from "effect";
import { RpcTest } from "effect/rpc";
import { livePreview, PREVIEW_CAPABILITY } from "../computerUse/preview/group.ts";
import { hostPlatform } from "../platform/index.ts";
import { simulatorCapable } from "../simulator/service.ts";
import { daemonCapabilities, LANGUAGE_CAPABILITIES } from "./serve.ts";
import { TRANSPORT_CAPABILITIES } from "./server.ts";
import { featureDefaults } from "./defaults/features.ts";

const languageCapabilities = new Set<Capability>(LANGUAGE_CAPABILITIES);

/** Served by the lazy language handlers, announced only where a language artifact runs. */
const languageServed = new Set<string>([
  ...Object.keys(LANGUAGE_RPC_CAPABILITIES),
  ...Object.entries(RPC_CAPABILITIES).flatMap(([tag, need]) =>
    [need].flat().some((c) => c !== null && languageCapabilities.has(c)) ? [tag] : []
  ),
]);

/** On a Host that can't run Simulators, `simulator.*` answers Unsupported and isn't announced. */
const simulatorServed = new Set<string>(
  simulatorCapable(hostPlatform())
    ? []
    : Object.entries(RPC_CAPABILITIES).flatMap(([tag, need]) => (need === "simulator" ? [tag] : []))
);

/** Without the capture tool the live preview answers Unsupported and isn't announced. */
const previewServed = new Set<string>(
  livePreview()
    ? []
    : Object.entries(RPC_CAPABILITIES).flatMap(([tag, need]) =>
        need === PREVIEW_CAPABILITY ? [tag] : []
      )
);

/** What `hello` announces: the transport's own capabilities with `serve.ts`'s. */
const announced = [...TRANSPORT_CAPABILITIES, ...daemonCapabilities];

/** Web App access is a frozen contract with typed stubs: announced once ENG-1703 serves it. */
const contractOnly = new Set<string>(
  Object.entries(RPC_CAPABILITIES).flatMap(([tag, need]) =>
    need === WEB_APP_ACCESS_CAPABILITY ? [tag] : []
  )
);

const conditional = (tag: string) =>
  languageServed.has(tag) ||
  simulatorServed.has(tag) ||
  previewServed.has(tag) ||
  contractOnly.has(tag);

test("this Daemon announces the capability of every RPC it serves, so no Client guard refuses it", () => {
  const refused = [...DaemonRpcs.requests.values()].flatMap(({ _tag: tag }) =>
    conditional(tag) || rpcAllowed(tag, announced) ? [] : [tag]
  );

  expect(refused).toEqual([]);
});

test("the Web App access stubs are not announced, so no Client offers the route yet", () => {
  expect(announced).not.toContain(WEB_APP_ACCESS_CAPABILITY);
});

test("production announces Shared Memory; a server using only the defaults does not supply it", async () => {
  expect(announced).toContain(SHARED_MEMORY_CAPABILITY);
  expect(TRANSPORT_CAPABILITIES).not.toContain(SHARED_MEMORY_CAPABILITY);

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(SharedMemoryRpcs);

        const view = { workspaceId: null };
        const id = LessonId.make("L-1");
        const target = { id, expectedRevision: LessonRevision.make(1) };

        const calls: ReadonlyArray<Effect.Effect<unknown, SharedMemoryError | Unsupported>> = [
          client["memory.search"](view),
          client["memory.read"]({ ...view, id }),
          client["memory.preview"](view),
          client["memory.revise"]({
            ...target,
            title: "Lesson",
            body: "Check the current evidence.",
          }),
          client["memory.forget"](target),
        ];

        for (const call of calls) {
          expect(yield* Effect.flip(call)).toEqual(
            new Unsupported({ capability: SHARED_MEMORY_CAPABILITY })
          );
        }
      }).pipe(Effect.provide(featureDefaults))
    )
  );
});
