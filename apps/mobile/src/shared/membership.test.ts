import { expect, test } from "bun:test";
import type { DaemonClient } from "@polaris/client/rpc";
import {
  ConstellationFinding,
  ConstellationId,
  ConstellationRejected,
  SessionId,
  type ShareRole,
  ShareTarget,
} from "@polaris/protocol";
import { Effect } from "effect";
import { readMembership, sharedConstellations } from "./membership.ts";
import { sessionRole } from "./roles.ts";

const S1 = SessionId.make("s1");

const graph = (
  id: string,
  lead: string,
  extra: { readonly navigator?: string; readonly createdAt?: string } = {}
) => ({
  id: ConstellationId.make(id),
  leadSessionId: SessionId.make(lead),
  navigatorSessionId: extra.navigator === undefined ? null : SessionId.make(extra.navigator),
  createdAt: extra.createdAt ?? "2026-12-01T00:00:00.000Z",
});

type Graph = ReturnType<typeof graph>;

/** A Host that answers these graphs and refuses any other. */
const hostWith = (graphs: ReadonlyArray<Graph>) => {
  const status = ({ constellationId }: { readonly constellationId: ConstellationId }) => {
    const found = graphs.find((g) => g.id === constellationId);

    return found === undefined
      ? Effect.fail(
          new ConstellationRejected({
            findings: [new ConstellationFinding({ code: "E-GONE", message: "gone", fix: "Ask" })],
            graph: null,
            revision: 1,
          })
        )
      : Effect.succeed({ constellation: found });
  };

  // SAFETY: readMembership makes this one call, and reads only the graph from it.
  return { "constellation.status": status as DaemonClient["constellation.status"] };
};

const onConstellation = (id: string, role: ShareRole) => ({
  target: ShareTarget.cases.Constellation.make({ constellationId: ConstellationId.make(id) }),
  role,
});

const commenting = {
  target: ShareTarget.cases.Session.make({ sessionId: S1 }),
  role: "commenter" as const,
};

/** The role s1 shows as once its graph is read, as `useSharedThread` puts the two together. */
const roleOn = async (
  graphs: ReadonlyArray<Graph>,
  live: ReadonlyArray<ReturnType<typeof onConstellation> | typeof commenting>,
  worker: string | null = null
) => {
  const constellationId = await Effect.runPromise(
    readMembership(
      hostWith(graphs),
      sharedConstellations(live),
      S1,
      worker === null ? null : { constellationId: ConstellationId.make(worker) }
    )
  );

  return sessionRole({ sessionId: S1, constellationId }, live, [], "host");
};

test.each([
  ["leads", [graph("c1", "s1")], null],
  ["navigates", [graph("c1", "other", { navigator: "s1" })], null],
  ["works for", [graph("c1", "other")], "c1"],
])(
  "a Contributor Share of the Constellation a session %s covers its thread (ENG-960)",
  async (_, graphs, worker) => {
    const live = [commenting, onConstellation("c1", "contributor")];

    expect(await roleOn(graphs, live, worker)).toBe("contributor");
  }
);

test("a Contributor Share of a Constellation the session isn't in leaves it a Commenter", async () => {
  const live = [commenting, onConstellation("c1", "contributor")];

  expect(await roleOn([graph("c1", "other")], live)).toBe("commenter");
  expect(await roleOn([graph("c1", "other")], live, "c2")).toBe("commenter");
  // Refused, or gone from the Host: nothing says it covers the thread.
  expect(await roleOn([], live)).toBe("commenter");
});

test("a session leading two counts in the older one, as on the Host", async () => {
  const graphs = [
    graph("c2", "s1", { createdAt: "2026-12-02T00:00:00.000Z" }),
    graph("c1", "s1", { createdAt: "2026-12-01T00:00:00.000Z" }),
  ];

  const live = [onConstellation("c2", "contributor"), onConstellation("c1", "commenter")];

  expect(await roleOn(graphs, live)).toBe("commenter");
});
