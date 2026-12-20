/** Probing a Service (06-8): a probe speaks only for its environment and connection. */
import "../../../test/dom.testing.ts";
import type { ExposureService, ExposureSnapshot } from "@polaris/protocol";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "bun:test";
import type { Result } from "../../../../shared/api.ts";
import type { AppState } from "../../../store/store.ts";
import type { ExposureApi, Watch } from "../data/api.ts";
import { snapshot } from "../preview/fixtures.ts";
import type { FixtureApi } from "../preview/fixtureApi.ts";
import { installExposureTeardown, mount } from "./mount.testing.tsx";

installExposureTeardown();

const PDF = "/invoices/:id/pdf";

/** An api whose probes wait for the test, and whose watches the test can send to. */
const heldApi = (initial: ExposureSnapshot) => {
  let current = initial;
  const watchers = new Map<Watch<ExposureSnapshot>, string | null>();
  const answers: Array<(result: Result<ExposureService>) => void> = [];
  const probes: Array<{ service: string; environment: string | null }> = [];

  const api: FixtureApi & ExposureApi = {
    probes,
    release: () => undefined,
    drop: () => undefined,
    watch: (_, environment, on) => {
      watchers.set(on, environment);
      queueMicrotask(() => on.next(current));

      return () => void watchers.delete(on);
    },
    environments: (_, on) => {
      queueMicrotask(() => on.next(["staging"]));

      return () => undefined;
    },
    probe: (_, service, environment) => {
      probes.push({ service, environment });

      return new Promise((resolve) => answers.push(resolve));
    },
  };

  /** The Daemon answers one route of the probe out, before the call itself returns. */
  const answerRoute = (path: string) => {
    current = {
      ...current,
      services: current.services.map((s) => ({
        ...s,
        routes: s.routes.map((r) =>
          r.path === path
            ? {
                ...r,
                probe: {
                  outcome: "open",
                  status: 200,
                  url: `http://x${path}`,
                  sendId: null,
                  at: Date.now(),
                },
              }
            : r
        ),
      })),
    };
    act(() => {
      for (const on of watchers.keys()) on.next(current);
    });
  };

  const settle = async (result: Result<ExposureService>) => {
    await act(async () => {
      answers.shift()?.(result);
      await Promise.resolve();
    });
  };

  /** A new scan lands: `edit` rewrites every Service. */
  const rescan = (edit: (service: ExposureService) => ExposureService) => {
    current = { ...current, services: current.services.map(edit) };
    act(() => {
      for (const on of watchers.keys()) on.next(current);
    });
  };

  return { api, answerRoute, settle, rescan };
};

const button = () => screen.getByTestId<HTMLButtonElement>("exposure-probe-button");

const rowOf = (path: string) =>
  screen.getAllByTestId("exposure-route").find((r) => r.textContent?.includes(path));

/** The Host drops (same connection epoch) or comes back (the next one). */
const setHost = (
  store: { setState: (f: (s: AppState) => Partial<AppState>) => void },
  state: "connected" | "offline"
) =>
  act(() =>
    store.setState((s) => ({
      hosts: s.hosts.map((h) => ({
        ...h,
        status: {
          ...h.status,
          state,
          epoch: state === "connected" ? h.status.epoch + 1 : h.status.epoch,
        },
      })),
    }))
  );

const startProbe = async (api: FixtureApi) => {
  await screen.findByText("Probe 1 not yet probed");
  fireEvent.click(button());
  await waitFor(() => expect(api.probes).toHaveLength(1));
};

test("a probe out while the Host is away says nothing of probing under the away state", async () => {
  const held = heldApi(snapshot(Date.now()));
  const { store } = mount(held.api);

  await startProbe(held.api);
  setHost(store, "offline");
  await screen.findByTestId("exposure-host-away");

  expect(screen.getByTestId("exposure-summary").textContent).not.toContain("Probing");
  expect(rowOf(PDF)?.textContent).not.toContain("queued");
  expect(screen.queryByText("probing")).toBeNull();
});

test("a probe sent in one environment doesn't queue the rows of another", async () => {
  const held = heldApi(snapshot(Date.now()));

  mount(held.api);
  await startProbe(held.api);
  fireEvent.click(await screen.findByText("staging"));

  await waitFor(() => expect(button().disabled).toBe(false));
  expect(rowOf(PDF)?.textContent).not.toContain("queued");
  expect(button().textContent).not.toContain("Probing");
});

test("a route the probe already answered shows its answer while the rest are still out", async () => {
  const held = heldApi(snapshot(Date.now()));

  mount(held.api);
  await startProbe(held.api);
  await waitFor(() => expect(rowOf(PDF)?.textContent).toContain("queued"));

  held.answerRoute(PDF);
  await waitFor(() => expect(rowOf(PDF)?.textContent).toContain("200"));
  expect(rowOf(PDF)?.textContent).not.toContain("queued");
});

test("a probe that never answered doesn't stop the Service being probed on the next connection", async () => {
  const held = heldApi(snapshot(Date.now()));
  const { store } = mount(held.api);

  await startProbe(held.api);
  setHost(store, "offline");
  setHost(store, "connected");

  await waitFor(() => expect(button().disabled).toBe(false));
  fireEvent.click(button());
  await waitFor(() => expect(held.api.probes).toHaveLength(2));
});

test("a refused probe's reason stays with its environment", async () => {
  const held = heldApi(snapshot(Date.now()));

  mount(held.api);
  await startProbe(held.api);
  await held.settle({ ok: false, error: { code: "Unknown", message: "the origin refused" } });
  await screen.findByRole("alert");

  fireEvent.click(await screen.findByText("staging"));
  await waitFor(() => expect(button().disabled).toBe(false));
  expect(screen.queryByText(/the origin refused/)).toBeNull();
});

test("a refused probe's reason isn't shown while the Host is away", async () => {
  const held = heldApi(snapshot(Date.now()));
  const { store } = mount(held.api);

  await startProbe(held.api);
  await held.settle({ ok: false, error: { code: "Unknown", message: "the origin refused" } });
  await screen.findByRole("alert");

  setHost(store, "offline");
  await screen.findByTestId("exposure-host-away");
  expect(screen.queryByText(/the origin refused/)).toBeNull();
});

test("a Service rescanned with no routes stops showing as probing, in the sidebar as in its panel", async () => {
  const held = heldApi(snapshot(Date.now()));

  mount(held.api);
  await startProbe(held.api);

  const probed = held.api.probes[0]?.service;

  const services = () =>
    within(screen.getByRole("region", { name: "Services" })).getAllByRole("button");

  await waitFor(() =>
    expect(services().some((b) => b.textContent?.includes("probing"))).toBe(true)
  );
  held.rescan((s) => (s.id === probed ? { ...s, routes: [] } : s));

  await screen.findByTestId("exposure-no-routes");
  expect(services().some((b) => b.textContent?.includes("probing"))).toBe(false);
  expect(screen.queryByTestId("exposure-probe-button")).toBeNull();
});
