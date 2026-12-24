import "../../test/dom.testing.ts";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { AttemptId, HostInfo, ResourceEvent } from "@polaris/protocol";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../routes/commands.ts";
import { hostModel, hostView } from "../../routes/fixtures.testing.ts";
import { createNavigation } from "../../routes/navigation.ts";
import { AppProvider } from "../../shell/hooks.ts";
import { applyResourceEvent, WORKER_SLOTS } from "../../store/hostResources.ts";
import { type AppState, initialState } from "../../store/store.ts";
import type { WorkerCap } from "../settings/model/resources.ts";
import { resetResourcesClient, setResourcesClient } from "../settings/resources.ts";
import { useFacts } from "./hooks.ts";
import { useLoadHeld } from "./loadHeld.tsx";
import type { ConstellationRecord } from "./model/index.ts";
import { c1Record } from "./preview/graph.ts";

const HOST = "local";

const SINCE = "2026-10-01T10:00:00.000Z";

afterEach(() => {
  cleanup();
  resetResourcesClient();
});

// No Daemon observations: a command seen running would win over the wait.
const record: ConstellationRecord = { ...c1Record(), projections: [] };

const { attempts, hostId } = record.constellation;

const working = attempts.filter(
  (a, at) =>
    a.state === "working" &&
    a.hostId === hostId &&
    !attempts.slice(at + 1).some((later) => later.taskId === a.taskId)
);

/** The first `count` working Attempts wait for a slot on the Lead's Host, in order. */
const queuedStore = (count: number) => {
  const base = hostModel([]);

  const resources = working.slice(0, count).reduce(
    (state, attempt) =>
      applyResourceEvent(
        state,
        ResourceEvent.cases.ResourceLeaseQueued.make({
          hostId,
          resource: WORKER_SLOTS,
          requestId: `slot-${attempt.id}`,
          sessionId: null,
          attemptId: AttemptId.make(attempt.id),
        }),
        SINCE
      ),
    base.resources
  );

  const view = hostView(HOST);

  const host = new HostInfo({
    hostId: hostId,
    hostname: "studio",
    platform: "darwin-arm64",
    daemonVersion: "0.1.0",
    homeDir: "/Users/ada",
    startedAt: SINCE,
  });

  return createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...view, status: { ...view.status, host } }],
    hostModels: { [HOST]: { ...base, resources } },
  }));
};

/** The Host answers with this cap; the reads it was asked for are counted. */
const answering = (cap: WorkerCap) => {
  const asked: Array<string> = [];

  const answer = (hostKey: string) => {
    asked.push(hostKey);

    return Promise.resolve({
      ok: true as const,
      value: {
        resources: [],
        resourceLeases: [],
        waiting: [],
        overdueLeaseIds: [],
        workerCap: cap,
      },
    });
  };

  setResourcesClient({
    get: answer,
    declare: answer,
    remove: answer,
    release: answer,
    setCap: answer,
  });

  return asked;
};

const Waits = ({ shown }: { readonly shown: ConstellationRecord }) => {
  const load = useLoadHeld(shown);
  const facts = useFacts(shown, load.held);

  const waits = working.slice(0, 2).map((attempt) => {
    const { activity } = facts.worker(attempt);

    if (activity?.kind !== "slot") return "none";

    return activity.underLoad === true ? "load" : "slot";
  });

  return (
    <>
      {load.probes}
      <span data-testid="waits">{waits.join(" ")}</span>
    </>
  );
};

const mount = async (count: number) => {
  const store = queuedStore(count);

  await act(async () => {
    render(
      <AppProvider
        value={{
          connection: {
            store,
            openSession: () => () => undefined,
            setDensity: () => undefined,
            setAppearance: () => undefined,
          },
          navigation: createNavigation({ app: store, storage: null }),
          commands: createCommandRegistry({ platform: "mac" }),
        }}
      >
        <Waits shown={record} />
      </AppProvider>
    );
  });

  return screen.getByTestId("waits");
};

const LOAD = { average: 87, cores: 12 };

test("the first waiter the configured cap has room for waits on load, the next for a slot", async () => {
  answering({ cap: 4, default: 4, working: 3, waiting: 2, effective: 3, load: LOAD });
  const waits = await mount(2);

  await waitFor(() => expect(waits.textContent).toBe("load slot"));
});

test("a full cap with no load is waited on as a slot", async () => {
  const asked = answering({ cap: 3, default: 4, working: 3, waiting: 2 });
  const waits = await mount(2);

  await waitFor(() => expect(asked).toEqual([HOST]));
  expect(waits.textContent).toBe("slot slot");
});

test("no Host is asked while no worker waits", async () => {
  const asked = answering({ cap: 4, default: 4, working: 0, waiting: 0 });

  await mount(0);
  expect(asked).toEqual([]);
});
