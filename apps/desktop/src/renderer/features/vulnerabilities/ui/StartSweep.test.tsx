/** "Start a sweep" (15-9): one start per Workspace at a time, its outcome kept, never repeated. */
import "../../../test/dom.testing.ts";
import "../../../app/slots.tsx";
import { VulnerabilityFeedItem } from "@polaris/protocol";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { Watch } from "../data/api.ts";
import { type FixtureApi, fixtureVulnerabilitiesApi } from "../preview/fixtureApi.ts";
import { fixtureSweeps, fixtureVulnerabilities } from "../preview/records.ts";
import type { RequestOutput, Result } from "../../../../shared/api.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { updateView } from "../model/store.ts";
import { resetSweepStarts } from "../model/sweepStart.ts";
import { UNKNOWN_ACCESS } from "../../harness/model/security.ts";
import { connectModelGate } from "../../harness/sendGate.ts";
import { AT, installVulnerabilitiesLayout, mount } from "./mount.testing.tsx";
import { StartSweepButton } from "./StartSweep.tsx";

installVulnerabilitiesLayout();

afterEach(() => {
  resetSweepStarts();
  connectModelGate(null);
});

type Answer = Result<RequestOutput<"dispatch">>;

/** A fresh fake bridge that still answers the Harness picker's Models, as `mount`'s does. */
const bridgeWithModels = () => {
  const bridge = installFakeBridge();

  bridge.answer("harness.models", ({ harness }) => ({
    ok: true,
    value: {
      harness,
      models: [],
      switchesModel: true,
      backgroundsCommands: false,
      runsShellCommands: false,
      steersAttachments: false,
      stopsSubagents: false,
      access: UNKNOWN_ACCESS,
      fetchedAt: "2026-12-04T00:00:00.000Z",
    },
  }));

  return bridge;
};

/** Holds each `dispatch` until the test answers it; counts them. */
const holdDispatches = (bridge: ReturnType<typeof installFakeBridge>) => {
  const waiting: Array<(answer: Answer) => void> = [];

  bridge.answer("dispatch", () => new Promise<Answer>((resolve) => waiting.push(resolve)));

  return {
    count: () => bridge.sent("dispatch").length,
    answer: async (answer: Answer) => {
      await act(async () => {
        waiting.shift()?.(answer);
        await Promise.resolve();
      });
    },
  };
};

const OK: Answer = { ok: true, value: { sequence: null } };

const REFUSED: Answer = { ok: false, error: { code: "Unknown", message: "No" } };

/** Mounts with sessions in the Workspace, so the form has a runner, and opens the header's form. */
const openForm = async () => {
  mount(fixtureVulnerabilitiesApi());

  const dispatches = holdDispatches(bridgeWithModels());

  fireEvent.click(await screen.findByTestId("vulnerabilities-start-sweep"));

  return dispatches;
};

const primary = () => screen.getByTestId<HTMLButtonElement>("start-sweep-button");

const status = () => screen.queryByRole("status")?.textContent ?? null;

const togglePopover = async () => {
  fireEvent.click(screen.getByTestId("vulnerabilities-start-sweep"));
  await waitFor(() => expect(screen.queryByTestId("start-sweep")).toBeNull());
  fireEvent.click(screen.getByTestId("vulnerabilities-start-sweep"));
  await screen.findByTestId("start-sweep");
};

test("a start in flight survives closing the popover, and its outcome shows when it opens again", async () => {
  const dispatches = await openForm();

  fireEvent.click(
    await screen.findByText("Start a sweep", { selector: "[data-testid=start-sweep-button]" })
  );
  await waitFor(() => expect(dispatches.count()).toBe(1));
  await togglePopover();

  expect(primary().disabled).toBe(true);
  fireEvent.click(primary());
  expect(dispatches.count()).toBe(1);

  await dispatches.answer(OK);
  await waitFor(() => expect(status()).toContain("A new agent session is sweeping"));
});

test("a started sweep doesn't offer the same start again", async () => {
  const dispatches = await openForm();

  fireEvent.click(await screen.findByTestId("start-sweep-button"));
  await waitFor(() => expect(dispatches.count()).toBe(1));
  await dispatches.answer(OK);
  await waitFor(() => expect(status()).toContain("A new agent session is sweeping"));

  fireEvent.click(primary());
  expect(dispatches.count()).toBe(1);
  expect(primary().disabled).toBe(true);
});

test("trying again after a failure drops the failure line while the new start is out", async () => {
  const dispatches = await openForm();

  fireEvent.click(await screen.findByTestId("start-sweep-button"));
  await waitFor(() => expect(dispatches.count()).toBe(1));
  await dispatches.answer(REFUSED);
  await waitFor(() => expect(status()).toContain("didn’t start"));

  fireEvent.click(primary());
  await waitFor(() => expect(dispatches.count()).toBe(2));
  expect(status() ?? "").not.toContain("didn’t start");
});

/** A Host key no other test reports Harnesses for: their availability is app-wide. */
const CHECKING = "sweep-checking-host";

test("while the Host's Harnesses are still being checked, the form never offers New session", async () => {
  const { store, navigation } = mount(fixtureVulnerabilitiesApi(), null, (s) => ({
    ...s,
    hosts: s.hosts.map((h) => (h.key === AT.hostKey ? { ...h, key: CHECKING } : h)),
    hostModels: Object.fromEntries(
      Object.entries(s.hostModels).map(([k, m]): [string, typeof m] =>
        k === AT.hostKey ? [CHECKING, { ...m, sessions: new Map() }] : [k, m]
      )
    ),
  }));

  // The Host's Harnesses are asked of this bridge, which never answers.
  bridgeWithModels().answer("harness.availability", () => new Promise(() => undefined));
  act(() => navigation.actions.selectWorkspace({ ...AT, hostKey: CHECKING }));
  expect(store.getState().hosts.some((h) => h.key === CHECKING)).toBe(true);
  fireEvent.click(await screen.findByTestId("vulnerabilities-start-sweep"));

  await waitFor(() =>
    expect(screen.getByTestId("model-picker").textContent).toBe("Checking harnesses…")
  );
  expect(primary().textContent).not.toBe("New session");
  expect(primary().disabled).toBe(true);
});

/** An api with no sweeps yet whose feed the test can send a new sweep on. */
const emptyApi = () => {
  const api = fixtureVulnerabilitiesApi({ vulnerabilities: [], sweeps: [] });
  const watchers: Array<Watch<VulnerabilityFeedItem>> = [];

  return {
    api: {
      ...api,
      watch: (at, checkout, on) => (watchers.push(on), api.watch(at, checkout, on)),
    } satisfies FixtureApi,
    arrive: () =>
      act(() => {
        const item = VulnerabilityFeedItem.cases.Changed.make({
          vulnerabilities: [],
          sweeps: fixtureSweeps(Date.now()),
        });

        for (const on of watchers) on.next(item);
      }),
  };
};

test("a sweep started from No sweeps yet doesn't speak for the header's form once sweeps arrive", async () => {
  const empty = emptyApi();

  mount(empty.api);

  const dispatches = holdDispatches(bridgeWithModels());

  const emptyPrimary = () =>
    within(screen.getByTestId("vulnerabilities-empty-start")).getByTestId<HTMLButtonElement>(
      "start-sweep-button"
    );

  await waitFor(() => expect(emptyPrimary().disabled).toBe(false));
  fireEvent.click(emptyPrimary());
  await waitFor(() => expect(dispatches.count()).toBe(1));
  await dispatches.answer(OK);
  await waitFor(() => expect(status()).toContain("A new agent session is sweeping"));

  empty.arrive();
  fireEvent.click(await screen.findByTestId("vulnerabilities-start-sweep"));
  await screen.findByTestId("start-sweep");

  expect(primary().textContent).toBe("Start a sweep");
  expect(primary().disabled).toBe(false);
  expect(status()).toBeNull();
});

test("closing the popover drops a settled start's line, and the next open offers a new start", async () => {
  const dispatches = await openForm();

  fireEvent.click(await screen.findByTestId("start-sweep-button"));
  await waitFor(() => expect(dispatches.count()).toBe(1));
  await dispatches.answer(REFUSED);
  await waitFor(() => expect(status()).toContain("didn’t start"));

  await togglePopover();

  expect(status()).toBeNull();
  expect(primary().disabled).toBe(false);
});

test("changing what to sweep drops a settled start's line", async () => {
  const dispatches = await openForm();

  fireEvent.click(await screen.findByTestId("start-sweep-button"));
  await waitFor(() => expect(dispatches.count()).toBe(1));
  await dispatches.answer(OK);
  await waitFor(() => expect(status()).toContain("A new agent session is sweeping"));

  fireEvent.change(screen.getByRole("textbox", { name: "What to sweep" }), {
    target: { value: "apps/api" },
  });

  expect(status()).toBeNull();
  expect(primary().textContent).toBe("Start a sweep");
});

test("'Sweep what’s unchecked' opens a fresh start for those parts, not the last one's outcome", async () => {
  const dispatches = await openForm();

  fireEvent.click(await screen.findByTestId("start-sweep-button"));
  await waitFor(() => expect(dispatches.count()).toBe(1));
  // The popover closes while the start is out; it settles before anything opens it again.
  fireEvent.click(screen.getByTestId("vulnerabilities-start-sweep"));
  await waitFor(() => expect(screen.queryByTestId("start-sweep")).toBeNull());
  await dispatches.answer(OK);

  act(() => updateView(AT, { tab: "sweeps" }));
  fireEvent.click(await screen.findByTestId("vulnerabilities-sweep-unchecked"));
  await screen.findByTestId("start-sweep");

  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "What to sweep" }).value).toBe(
    [
      "workers/thumbnails/",
      "api/admin/import.ts",
      "api/billing/webhook.ts",
      "api/billing/portal.ts",
      "auth/oauth/callback.ts",
      "auth/magic-link.ts",
    ].join(", ")
  );
  expect(status()).toBeNull();
  expect(primary().textContent).toBe("Start a sweep");
});

test("the header's form starts nothing while its button is off", async () => {
  mount(
    fixtureVulnerabilitiesApi(),
    <StartSweepButton at={AT} sweeps={[]} scope="" open disabled onOpenChange={() => undefined} />
  );
  bridgeWithModels();

  await screen.findByTestId("start-sweep");
  expect(primary().disabled).toBe(true);
});

test("a Sweep copying a session that runs with Daybreak shows it and starts with it", async () => {
  const { store } = mount(fixtureVulnerabilitiesApi(), null, (s) => ({
    ...s,
    hosts: s.hosts.map((h) =>
      h.key === AT.hostKey
        ? {
            ...h,
            status: { ...h.status, capabilities: [...h.status.capabilities, "session.daybreak"] },
          }
        : h
    ),
    hostModels: Object.fromEntries(
      Object.entries(s.hostModels).map(([k, m]): [string, typeof m] => [
        k,
        k === AT.hostKey
          ? {
              ...m,
              sessions: new Map(
                [...m.sessions].map(([id, entry]) => [
                  id,
                  {
                    ...entry,
                    session: {
                      ...entry.session,
                      harness: "codex",
                      model: "gpt-6-sol",
                      daybreak: true,
                    },
                  },
                ])
              ),
            }
          : m,
      ])
    ),
  }));

  connectModelGate(store);
  const bridge = bridgeWithModels();

  bridge.answerOk("dispatch", { sequence: null });
  fireEvent.click(await screen.findByTestId("vulnerabilities-start-sweep"));

  await waitFor(() =>
    expect(screen.getByTestId("model-picker").getAttribute("aria-label")).toContain("Daybreak on")
  );
  fireEvent.click(primary());
  await waitFor(() => expect(bridge.sent("dispatch").length).toBe(1));

  const { command } = bridge.sent("dispatch")[0] ?? {};

  expect(command?._tag).toBe("StartSession");
  expect(command !== undefined && "daybreak" in command ? command.daybreak : null).toBe(true);
});

const pickerLabel = () => screen.getByTestId("model-picker").getAttribute("aria-label");

test("an untouched default holds while agents run and sweeps arrive", async () => {
  const api = fixtureVulnerabilitiesApi({
    vulnerabilities: fixtureVulnerabilities(Date.now()),
    sweeps: [],
  });

  const watchers: Array<Watch<VulnerabilityFeedItem>> = [];

  const { store } = mount({
    ...api,
    watch: (at, checkout, on) => (watchers.push(on), api.watch(at, checkout, on)),
  } satisfies FixtureApi);

  bridgeWithModels();
  fireEvent.click(await screen.findByTestId("vulnerabilities-start-sweep"));
  await screen.findByTestId("start-sweep");
  const opened = pickerLabel();
  const model = store.getState().hostModels[AT.hostKey];
  const [id, entry] = [...(model?.sessions ?? [])][0] ?? [];

  if (model === undefined || id === undefined || entry === undefined) throw new Error("no session");

  // The other runners' turn to be newest: one on a Model the form didn't open on.
  act(() =>
    store.setState((s) => ({
      hostModels: {
        ...s.hostModels,
        [AT.hostKey]: {
          ...model,
          sessions: new Map(model.sessions).set(id, {
            ...entry,
            session: {
              ...entry.session,
              harness: "claude",
              model: "mythos-5.2",
              updatedAt: "2027-01-01T00:00:00.000Z",
            },
          }),
        },
      },
    }))
  );
  expect(pickerLabel()).toBe(opened);

  act(() => {
    const item = VulnerabilityFeedItem.cases.Changed.make({
      vulnerabilities: [],
      // The last of these ran on the Harness the form opened on.
      sweeps: fixtureSweeps(Date.now()).slice(0, 5),
    });

    for (const on of watchers) on.next(item);
  });
  expect(pickerLabel()).toBe(opened);
});
