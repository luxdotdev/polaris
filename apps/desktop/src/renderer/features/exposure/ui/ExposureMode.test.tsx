/** The Exposure view end to end on the fixture api, recording the probes it asks for. */
import "../../../test/dom.testing.ts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "bun:test";
import { fixtureExposureApi } from "../preview/fixtureApi.ts";
import { snapshot } from "../preview/fixtures.ts";
import { mount } from "./mount.testing.tsx";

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
    "Anyone can reach 8 of 41 routes without signing in: 4 confirmed by a probe, 4 not yet. 2 routes behave differently from what the code implies."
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

  expect(away.textContent).toContain("Mac Studio is offline");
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
