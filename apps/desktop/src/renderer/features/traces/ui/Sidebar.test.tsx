import { TraceAvailability, type TracesSnapshot } from "@polaris/protocol";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { TracesApi } from "../data/api.ts";
import { FIXTURE_DETAILS } from "../preview/fixtures.ts";
import { mountTraces, scripted } from "./mode.testing.tsx";
import { TracesSidebar } from "./Sidebar.tsx";
import { AT } from "./mode.testing.tsx";

afterEach(cleanup);

const LISTED: TracesSnapshot = {
  availability: TraceAvailability.cases.Listening.make({}),
  userExported: false,
  endpoint: null,
  traces: FIXTURE_DETAILS.map((d) => d.summary),
  total: FIXTURE_DETAILS.length,
};

const sidebar = (api: TracesApi) =>
  mountTraces(
    api,
    <TracesSidebar at={AT} hostKey={AT.hostKey} workspaceId="ledger" traceId={null} spanId={null} />
  );

test("the first read says it is reading instead of leaving the sidebar blank (14-17)", () => {
  const silent = scripted(() => []);

  sidebar({ ...silent.api, watch: () => () => undefined });

  expect(screen.getByTestId("traces-sidebar-reading").textContent).toBe("Reading traces…");
});

test("a watch that fails after listing keeps its rows and says it failed", async () => {
  const fake = scripted(() => FIXTURE_DETAILS);

  fake.publish(() => LISTED);
  sidebar(fake.api);
  await screen.findAllByTestId("traces-row");

  fake.dropAll({ code: "E-TRACES", message: "The trace store closed" });

  expect(screen.getAllByTestId("traces-row")).toHaveLength(LISTED.traces.length);
  expect(screen.getByTestId("traces-sidebar-failed").textContent).toBe("The trace store closed");
});
