/** The Exposure view end to end on the fixture api, recording the probes it asks for. */
import "../../../test/dom.testing.ts";
import type { ExposureService } from "@polaris/protocol";
import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "bun:test";
import { requestsView } from "../../requests/index.ts";
import { useSendLogView } from "../../requests/model/sendLogView.ts";
import { fixtureRequestsApi } from "../../requests/preview/fixtureApi.ts";
import { fixtureSend } from "../../requests/preview/sendLogFixtures.ts";
import { updateView } from "../model/store.ts";
import { HOST, SESSION } from "../preview/appState.ts";
import { fixtureExposureApi } from "../preview/fixtureApi.ts";
import { LEDGER, snapshot } from "../preview/fixtures.ts";
import { installExposureTeardown, mount } from "./mount.testing.tsx";

installExposureTeardown();

const groups = () =>
  within(screen.getByTestId("exposure-routes"))
    .getAllByRole("region")
    .map((g) => g.getAttribute("aria-label"));

test("routes that differ from the code come first, say how in words, and carry their Vulnerability", async () => {
  mount(fixtureExposureApi(snapshot(Date.now())));

  const differs = await screen.findByRole("region", { name: "Differs from the code" });
  const [first, second, ...rest] = within(differs).getAllByTestId("exposure-route");

  if (first === undefined || second === undefined) throw new Error("Two differing routes");
  expect(rest).toHaveLength(0);
  expect(groups()).toEqual(["Differs from the code", "Without signing in", "Signed in"]);
  expect(first.textContent).toContain("Code: signed in · Probe: 200 without signing in");
  expect(second.textContent).toContain("Code: anyone · Probe: 401 asks for sign-in");
  await waitFor(() => expect(within(first).getByText("High")).toBeTruthy());
  expect(within(second).queryByText("High")).toBeNull();
  expect(screen.getByTestId("exposure-summary").textContent).toBe(
    "Anyone can reach 8 of 41 routes without signing in: 4 confirmed by a probe, 1 not yet probed and 3 writes (never probed). 2 routes behave differently from what the code implies."
  );
  expect(screen.getByTestId("exposure-probe-button").textContent).toContain(
    "Probe 1 not yet probed"
  );
  expect(screen.getByTestId("exposure-signed-in").textContent).toContain(
    "24 refused a probe · 401 · 8 by the code only"
  );
});

test("the probe button probes the open Service in the chosen environment, and rows fill in", async () => {
  const api = fixtureExposureApi(snapshot(Date.now()));

  mount(api);
  await screen.findByText("Probe 1 not yet probed");

  fireEvent.click(await screen.findByText("staging"));
  await waitFor(() =>
    expect(screen.getByTestId("exposure-probe-button")).toHaveProperty("disabled", false)
  );
  fireEvent.click(screen.getByTestId("exposure-probe-button"));

  await waitFor(() =>
    expect(screen.getByTestId("exposure-probe-button").textContent).toContain("Probe again")
  );
  expect(api.probes).toEqual([{ service: "apps/api", environment: "staging" }]);

  const invoices = screen
    .getAllByTestId("exposure-route")
    .find((r) => r.textContent?.includes("/invoices/:id/pdf"));

  expect(invoices?.textContent).toContain("200 · now");
});

test("with no Services, it names the frameworks it recognises and offers no probe", async () => {
  mount(fixtureExposureApi(snapshot(Date.now(), [])));

  const empty = await screen.findByTestId("exposure-no-services");

  expect(empty.textContent).toContain("No services found in ledger");
  expect(empty.textContent).toContain("Next.js · Hono · Express · Effect · Fastify · Koa · NestJS");
  expect(screen.queryByTestId("exposure-probe-button")).toBeNull();
});

test("while the Host is offline the last routes stay, as of their scan, with probing off", async () => {
  mount(fixtureExposureApi(snapshot(Date.now(), undefined, Date.now() - 2 * 3_600_000)), {
    offline: true,
  });

  const away = await screen.findByTestId("exposure-host-away");

  expect(away.textContent).toContain("Vega Studio is offline");
  expect(away.textContent).toContain("This is what it found 2h ago");
  expect(screen.getAllByTestId("exposure-route").length).toBeGreaterThan(0);
  expect(screen.queryByTestId("exposure-probe-button")).toBeNull();
  expect(screen.queryByText("Probe again")).toBeNull();
});

test("a Service with no routes says why nothing in it is reachable", async () => {
  mount(fixtureExposureApi(snapshot(Date.now())));

  const worker = (await screen.findAllByTestId("exposure-service")).find((s) =>
    s.textContent?.includes("billing-worker")
  );

  if (worker === undefined) throw new Error("No billing-worker service");
  fireEvent.click(worker);

  expect((await screen.findByTestId("exposure-no-routes")).textContent).toContain(
    "No HTTP routes. It serves no requests"
  );
});

test("after switching environment, nothing is probed and no origin shows until that environment's snapshot arrives", async () => {
  const api = fixtureExposureApi(snapshot(Date.now()), {
    origins: { staging: "https://staging.example.test" },
    held: ["staging"],
  });

  mount(api);
  expect((await screen.findByTestId("exposure-origin-pill")).textContent).toContain(
    "localhost:4000"
  );

  fireEvent.click(await screen.findByText("staging"));

  await screen.findByTestId("exposure-origin-switching");
  expect(screen.queryByTestId("exposure-origin-pill")).toBeNull();
  expect(screen.queryByText("localhost:4000")).toBeNull();
  expect(screen.getByTestId("exposure-probe-button")).toHaveProperty("disabled", true);
  expect(screen.queryByText("Probe again")).toBeNull();
  fireEvent.keyDown(window, { key: "Enter", metaKey: true });
  fireEvent.click(screen.getByTestId("exposure-probe-button"));
  expect(api.probes).toEqual([]);

  api.release("staging");

  const pill = await screen.findByTestId("exposure-origin-pill");

  expect(pill.textContent).toContain("staging.example.test");
  expect(pill.textContent).toContain("remote origin");
  expect(screen.getByTestId("exposure-probe-button")).toHaveProperty("disabled", false);
  // The same key that sent nothing above probes now.
  fireEvent.keyDown(window, { key: "Enter", metaKey: true });
  await waitFor(() =>
    expect(api.probes).toEqual([{ service: "apps/api", environment: "staging" }])
  );
});

test("⌘↵ works from the moment the probe button shows enabled (ENG-1747)", async () => {
  const api = fixtureExposureApi(snapshot(Date.now()), { held: ["staging"] });

  mount(api);
  await screen.findByTestId("exposure-origin-pill");
  fireEvent.click(await screen.findByText("staging"));
  await screen.findByTestId("exposure-origin-switching");

  const button = screen.getByTestId<HTMLButtonElement>("exposure-probe-button");
  const enabled = Promise.withResolvers<void>();

  // Called right after the commit that enables the button, before any passive effect of it.
  const observer = new MutationObserver(() => {
    if (button.disabled) return;
    observer.disconnect();
    button.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true })
    );
    enabled.resolve();
  });

  observer.observe(button, { attributes: true });
  api.release("staging");
  await enabled.promise;

  expect(api.probes).toEqual([{ service: "apps/api", environment: "staging" }]);
});

test("'Open send in Requests' selects the probe's own Send in the agent session's send log", async () => {
  const sendId = "a1b2c3d4";

  const requests = fixtureRequestsApi({
    sends: [
      fixtureSend(
        {
          id: sendId,
          minutesAgo: 4,
          method: "GET",
          url: "http://localhost:4000/admin/exports/1",
          outcome: "ok",
          status: 200,
          durationMs: 38,
        },
        Date.now()
      ),
    ],
  });

  const probedBy = (s: ExposureService): ExposureService => ({
    ...s,
    routes: s.routes.map((r) => (r.probe === null ? r : { ...r, probe: { ...r.probe, sendId } })),
  });

  const shown = snapshot(Date.now());

  const { navigation } = mount(
    fixtureExposureApi({ ...shown, services: shown.services.map(probedBy) }),
    { requests }
  );

  fireEvent.click(await screen.findByText("Open send in Requests"));

  await waitFor(() => expect(navigation.current().mode).toBe("requests"));
  expect(navigation.current()).toMatchObject({ hostKey: HOST, sessionId: SESSION });

  const view = renderHook(() => useSendLogView({ hostKey: HOST, sessionId: SESSION }));

  expect(view.result.current.selected).toBe(sendId);
  expect(requestsView({ hostKey: HOST, sessionId: SESSION }).sidebar).toBe("send-log");
});

test("when the Host drops while open, the last routes stay dimmed as of their scan, with probing off", async () => {
  const api = fixtureExposureApi(snapshot(Date.now(), undefined, Date.now() - 5 * 60_000));
  const { store } = mount(api);

  await screen.findByTestId("exposure-probe-button");

  act(() => {
    store.setState((s) => ({
      hosts: s.hosts.map((h) => ({ ...h, status: { ...h.status, state: "offline" as const } })),
    }));
    api.drop();
  });

  const away = await screen.findByTestId("exposure-host-away");

  expect(away.textContent).toContain("This is what it found 5m ago");
  expect(screen.getByTestId("exposure-routes").className).toContain("opacity-(--opacity-dimmed)");
  expect(screen.getAllByTestId("exposure-route").length).toBeGreaterThan(0);
  expect(screen.queryByTestId("exposure-unavailable")).toBeNull();
  expect(screen.queryByTestId("exposure-probe-button")).toBeNull();
});

test("06-7: opening Exposure while the Host is offline with no snapshot shows HostAway and Reconnect", async () => {
  const api = fixtureExposureApi(snapshot(Date.now()));

  const silentOfflineApi = {
    ...api,
    watch: (
      _at: Parameters<typeof api.watch>[0],
      _env: string | null,
      on: Parameters<typeof api.watch>[2]
    ) => {
      queueMicrotask(() => on.end?.({ code: "Disconnected", message: "The connection closed" }));

      return () => undefined;
    },
  };

  mount(silentOfflineApi, { offline: true });

  const away = await screen.findByTestId("exposure-host-away-empty");

  expect(away.textContent).toContain("Vega Studio is offline");
  expect(within(away).getByRole("button", { name: "Reconnect" })).toBeTruthy();
  expect(screen.queryByTestId("exposure-unavailable")).toBeNull();
});

test("06-7: a failed environment switch shows the error in the panel and keeps the sidebar to switch back", async () => {
  const base = fixtureExposureApi(snapshot(Date.now()), {
    origins: { staging: "https://staging.example.test" },
  });

  const failingStagingApi = {
    ...base,
    watch: (
      at: Parameters<typeof base.watch>[0],
      env: string | null,
      on: Parameters<typeof base.watch>[2]
    ) => {
      if (env === "staging") {
        queueMicrotask(() =>
          on.end?.({ code: "BadEnvironment", message: "Can’t read staging environment" })
        );

        return () => undefined;
      }

      return base.watch(at, env, on);
    },
  };

  mount(failingStagingApi);
  await screen.findByTestId("exposure-origin-pill");

  fireEvent.click(await screen.findByText("staging"));

  const failed = await screen.findByTestId("exposure-unavailable");

  expect(failed.textContent).toContain("Can’t read staging environment");
  expect(failed.textContent).not.toContain("Update the daemon");

  // Sidebar stays mounted with Origins so the user can switch back.
  fireEvent.click(screen.getByText("no environment"));
  expect((await screen.findByTestId("exposure-origin-pill")).textContent).toContain(
    "localhost:4000"
  );
});

test("06-7: end(error) arriving before Host flips away still resolves to HostAway and recovers on reconnect", async () => {
  const snap = snapshot(Date.now());
  let emit: Parameters<typeof fixtureExposureApi>[0] | null = null;

  let watcher: {
    next: (s: typeof snap) => void;
    end?: (e: { code: string; message: string } | null) => void;
  } | null = null;

  const base = fixtureExposureApi(snap);

  const controlledApi = {
    ...base,
    watch: (
      _at: Parameters<typeof base.watch>[0],
      _env: string | null,
      on: Parameters<typeof base.watch>[2]
    ) => {
      watcher = on;

      if (emit !== null) {
        const nextSnap = emit;

        queueMicrotask(() => on.next(nextSnap));
      }

      return () => {
        if (watcher === on) watcher = null;
      };
    },
  };

  const { store } = mount(controlledApi);

  expect(screen.getByTestId("exposure-loading")).toBeTruthy();

  // Disconnect error arrives before Connection State flips from connected to reconnecting.
  act(() => {
    watcher?.end?.({ code: "Disconnected", message: "The connection closed" });
  });
  expect(screen.getByTestId("exposure-unavailable")).toBeTruthy();

  act(() => {
    store.setState((s) => ({
      hosts: s.hosts.map((h) => ({
        ...h,
        status: { ...h.status, state: "reconnecting" as const },
      })),
    }));
  });

  const away = await screen.findByTestId("exposure-host-away-empty");

  expect(away.textContent).toContain("Reconnecting to Vega Studio");
  expect(screen.queryByTestId("exposure-unavailable")).toBeNull();

  // Reconnect bumps the epoch: watch reopens and recovers to Ready.
  emit = snap;
  act(() => {
    store.setState((s) => ({
      hosts: s.hosts.map((h) => ({
        ...h,
        status: { ...h.status, state: "connected" as const, epoch: h.status.epoch + 1 },
      })),
    }));
  });

  await screen.findByTestId("exposure-probe-button");
});

test("RVN 4 (ENG-1540): a remembered environment that fails with nothing kept offers Retry and a way back to no environment", async () => {
  const base = fixtureExposureApi(snapshot(Date.now()), {
    origins: { staging: "https://staging.example.test" },
  });

  let stagingWatches = 0;

  const failingStagingApi = {
    ...base,
    watch: (
      at: Parameters<typeof base.watch>[0],
      env: string | null,
      on: Parameters<typeof base.watch>[2]
    ) => {
      if (env === "staging") {
        stagingWatches++;
        queueMicrotask(() => on.end?.({ code: "Internal", message: "Can’t map the checkout" }));

        return () => undefined;
      }

      return base.watch(at, env, on);
    },
  };

  updateView(
    { hostKey: HOST, workspaceId: LEDGER, sessionId: SESSION },
    { environment: "staging" }
  );
  mount(failingStagingApi);

  const failed = await screen.findByTestId("exposure-unavailable");

  expect(failed.textContent).toContain("Retry to map them again");
  expect(failed.textContent).not.toContain("Internal");
  // Nothing was kept, so the sidebar has no Origins to switch back with.
  expect(screen.queryByTestId("exposure-origin-pill")).toBeNull();

  const before = stagingWatches;

  fireEvent.click(within(failed).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(stagingWatches).toBe(before + 1));
  expect(await screen.findByTestId("exposure-unavailable")).toBeTruthy();

  fireEvent.click(
    within(screen.getByTestId("exposure-unavailable")).getByRole("button", {
      name: "Use no environment",
    })
  );
  expect((await screen.findByTestId("exposure-origin-pill")).textContent).toContain(
    "localhost:4000"
  );
  expect(screen.queryByTestId("exposure-unavailable")).toBeNull();
});
