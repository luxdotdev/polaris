import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { HostView } from "../../../../shared/api.ts";
import { installFakeBridge, type FakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { resetTelemetry } from "./data.ts";
import {
  DEV_APP,
  DNT,
  type FakeHost,
  fakeApp,
  fakeDaemons,
  host,
  id,
  mountWith,
  report,
  status,
  resetChoice,
  useChoice,
} from "./fixtures.testing.tsx";
import { TelemetryPage } from "./TelemetryPage.tsx";
import { actAs, CLIENTS } from "../../../test/client.testing.ts";

let fake: FakeBridge;

const timeZone = process.env.TZ;

beforeAll(() => {
  process.env.TZ = "UTC";
});

afterAll(() => {
  if (timeZone === undefined) delete process.env.TZ;
  else process.env.TZ = timeZone;
});

beforeEach(() => {
  fake = installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  resetTelemetry();
  resetChoice();
});

const STUDIO = host("studio", "Vega Studio");

const VM = host("vm", "Linux VM");

const PI = host("pi", "Raspberry Pi 4");

const mount = (
  hosts: ReadonlyArray<HostView>,
  daemons: Readonly<Record<string, FakeHost>>,
  app?: FakeHost
) => {
  fakeDaemons(fake, daemons);

  if (app !== undefined) fakeApp(fake, app);

  return mountWith(hosts, <TelemetryPage />);
};

const card = (title: string) => {
  const heading = screen.getAllByRole("heading").find((h) => h.textContent === title);
  const section = heading?.closest("section");

  if (section == null) throw new Error(`no card ${title}`);

  return section;
};

const nodeFact = (hostKey: string) =>
  document.querySelector(`[data-testid="telemetry-node"][data-host="${hostKey}"]`)?.textContent;

const toneOf = (hostKey: string) =>
  document
    .querySelector(`[data-testid="telemetry-node"][data-host="${hostKey}"]`)
    ?.getAttribute("data-tone");

test("sending hosts show their last report hour, and a DO_NOT_TRACK host is dashed with its reason", async () => {
  useChoice(fake, { noticeDismissedAt: "2026-12-09T10:00:00.000Z" });
  await mount([STUDIO, VM, PI], {
    vm: { status: status({ lastReportHour: "2026-12-09T15:00:00.000Z" }) },
    pi: { status: DNT },
  });

  expect(nodeFact("studio")).toBe("Vega Studio14:00");
  expect(nodeFact("vm")).toBe("Linux VM15:00");
  expect(toneOf("pi")).toBe("off");
  const where = card("Where it goes").textContent;
  expect(where).toContain("Sending from 3 of 4 · last report 15:00");
  expect(where).toContain("Raspberry Pi 4 sends nothing: DO_NOT_TRACK is set there.");
  expect(card("Installation IDs").textContent).toContain("Not sent · DO_NOT_TRACK");
});

test("a held host and one with no report yet each say so", async () => {
  useChoice(fake, { noticeDismissedAt: "2026-12-09T10:00:00.000Z" });
  await mount([STUDIO, VM], {
    studio: { status: status({ state: "held", reason: "notice-pending" }) },
    vm: { status: status({ lastReportHour: null }), lastReport: null },
  });

  expect(nodeFact("studio")).toBe("Vega StudioHELD");
  expect(nodeFact("vm")).toBe("Linux VMNO REPORT");
  expect(card("Where it goes").textContent).toContain(
    "Vega Studio holds its reports until you dismiss the notice."
  );
});

test("Reconnecting, Needs Attention and Offline hosts each get their own words", async () => {
  useChoice(fake, { noticeDismissedAt: "2026-12-09T10:00:00.000Z" });
  await mount(
    [
      host("pi", "Raspberry Pi 4", "reconnecting"),
      host("vm", "Linux VM", "needs-attention"),
      host("box", "Build box", "offline"),
    ],
    {}
  );

  expect(nodeFact("pi")).toBe("Raspberry Pi 4RECONNECTING");
  expect(nodeFact("vm")).toBe("Linux VMNEEDS ATTENTION");
  expect(nodeFact("box")).toBe("Build boxOFFLINE");
  expect(card("Where it goes").textContent).toContain(
    "Raspberry Pi 4 is reconnecting; its status shows once it’s back. " +
      "Linux VM needs attention before it can connect; its status shows once it does. " +
      "Build box is offline, so its status is unknown here."
  );
  const ids = card("Installation IDs").textContent;
  expect(ids).toContain("Raspberry Pi 4Reconnecting");
  expect(ids).toContain("Linux VMNeeds attention");
  expect(
    [...document.querySelectorAll('[data-slot="settings-host-row"][data-offline]')].map(
      (row) => row.textContent
    )
  ).toEqual(["Build boxOffline"]);
});

test("This Mac · app is a source in Where it goes, counted and named in the status", async () => {
  useChoice(fake, { noticeDismissedAt: "2026-12-09T10:00:00.000Z" });
  fakeDaemons(fake, {});
  fakeApp(fake, { status: DEV_APP, ids: [] });
  await mountWith([STUDIO], <TelemetryPage />);

  expect(nodeFact("\u0000client")).toBe("This Mac · appOFF · DEV BUILD");
  const where = card("Where it goes").textContent;
  expect(where).toContain("Sending from 1 of 2");
  expect(where).toContain("This Mac · app sends nothing: it runs a development build.");
});

test("while hosts are still answering the card says it is checking, not that all send", async () => {
  useChoice(fake, { noticeDismissedAt: "2026-12-09T10:00:00.000Z" });
  fakeDaemons(fake, {});
  fake.answer("telemetry.status", () => new Promise(() => undefined));
  await mountWith([STUDIO, VM], <TelemetryPage />);

  const where = card("Where it goes").textContent;
  expect(where).toContain("Sending from 1 of 3 · checking 2");
  expect(where).toContain("Checking Vega Studio, Linux VM…");
  expect(where).not.toContain("Every host sends");
  expect(card("Last report").textContent).toContain("Checking hosts…");
});

test("no report on any host shows the empty Last report, without Copy", async () => {
  useChoice(fake, { noticeDismissedAt: "2026-12-09T10:00:00.000Z" });
  await mount([STUDIO], { studio: { status: status({ lastReportHour: null }), lastReport: null } });

  const last = within(card("Last report"));
  expect(last.getByText("No report yet")).not.toBeNull();
  expect(last.queryByRole("button", { name: "Copy" })).toBeNull();
  expect(card("Where it goes").textContent).toContain("Vega Studio hasn’t sent a report yet");
});

test("the newest report is shown as JSON with its host and hour, and Copy copies it", async () => {
  useChoice(fake, { noticeDismissedAt: "2026-12-09T10:00:00.000Z" });
  fake.answerOk("clipboard.write", null);
  await mount([VM, STUDIO], {
    studio: { lastReport: report("2026-12-09T13:00:00.000Z") },
    vm: { lastReport: report("2026-12-09T14:00:00.000Z") },
  });

  const last = card("Last report");
  expect(last.textContent).toContain("Linux VM · 14:00 to 15:00");
  expect(last.textContent).toContain("Exactly what left Linux VM");
  await act(async () => fireEvent.click(within(last).getByRole("button", { name: "Copy" })));

  const copied = fake.sent("clipboard.write")[0]?.text ?? "";
  expect(JSON.parse(copied)).toEqual(report("2026-12-09T14:00:00.000Z").report);
});

test("a Daemon whose telemetry RPCs are not implemented yet reads as an error, not as off", async () => {
  useChoice(fake, { noticeDismissedAt: "2026-12-09T10:00:00.000Z" });
  await mount(
    [STUDIO],
    {
      studio: {
        refuse: {
          code: "TelemetryNotImplemented",
          message: "telemetry.status is not implemented yet",
        },
      },
    },
    { status: DEV_APP }
  );

  expect(nodeFact("studio")).toBe("Vega StudioERROR");
  expect(card("Where it goes").textContent).toContain(
    "Couldn’t read Vega Studio: telemetry.status is not implemented yet"
  );
  expect(
    within(card("Installation IDs")).getByRole("button", { name: "Reset IDs" })
  ).toHaveProperty("disabled", true);
});

test("a host whose own choice differs shows what it actually sends", async () => {
  useChoice(fake, { noticeDismissedAt: "2026-12-09T10:00:00.000Z" });
  await mount([STUDIO], {
    studio: {
      status: status({ tiers: { usageMetrics: true, crashReports: false, cpuProfiles: false } }),
    },
  });

  expect(card("Where it goes").textContent).toContain(
    "Vega Studio sends usage metrics only, as set there."
  );
});

test("opening the page releases the notice's hold once", async () => {
  useChoice(fake);
  await mount([STUDIO], {});

  const saved = fake.sent("settings.setProductTelemetry");
  expect(saved).toHaveLength(1);
  expect(saved[0]?.value.noticeDismissedAt).not.toBeNull();
  expect(saved[0]?.value.explicit).toBe(false);
});

test("a switch saves every tier as an explicit choice, starting from the channel's defaults", async () => {
  useChoice(fake, { noticeDismissedAt: "2026-12-09T10:00:00.000Z" });
  await mount([STUDIO], {});
  const sent = within(card("What's sent"));

  expect(card("What's sent").textContent).toContain("Stable defaults");
  await act(async () => fireEvent.click(sent.getByRole("switch", { name: "CPU profiles" })));

  expect(fake.sent("settings.setProductTelemetry").map((s) => s.value)).toEqual([
    {
      usageMetrics: true,
      crashReports: true,
      cpuProfiles: true,
      explicit: true,
      noticeDismissedAt: "2026-12-09T10:00:00.000Z",
    },
  ]);
  expect(card("What's sent").textContent).toContain("Your choices");
});

/** The Web App's bridge refuses local-Host RPCs, as `apps/web`'s request router does. */
const refuseLocalRpcs = () => {
  for (const method of ["telemetry.installationIds", "telemetry.resetInstallationIds"] as const)
    fake.refuse(method, { code: "Unsupported", message: `${method} is not available here` });
};

test.each(CLIENTS)(
  "the %s keeps each Host's status and last report; only the Desktop App reads and resets IDs",
  async (client) => {
    useChoice(fake, { noticeDismissedAt: "2026-12-09T10:00:00.000Z" });
    actAs(client);
    fakeDaemons(fake, { studio: { ids: ["3f9a"] } });

    if (client === "Web App") refuseLocalRpcs();
    await mountWith([STUDIO], <TelemetryPage />);
    const web = client === "Web App";

    expect(fake.sent("telemetry.installationIds").length === 0).toBe(web);
    expect(nodeFact("studio")).toBe("Vega Studio14:00");
    expect(card("Where it goes").textContent).toContain(
      web ? "Sending from 1 of 1 · last report 14:00" : "Sending from 2 of 2 · last report 14:00"
    );
    expect(card("Last report").textContent).toContain("Exactly what left Vega Studio");
    expect(screen.getByTestId("telemetry-report-json").textContent).toContain("orchestrate");
    const ids = within(card("Installation IDs"));
    expect(card("Installation IDs").textContent).toContain(
      web ? "Vega StudioDesktop App only" : "Vega Studio3f9a…3f9a"
    );
    expect(ids.queryByRole("button", { name: "Reset IDs" }) === null).toBe(web);
    expect(fake.sent("telemetry.resetInstallationIds")).toEqual([]);
  }
);

test("a host whose last report couldn't be read says so, not that nothing was sent", async () => {
  useChoice(fake, { noticeDismissedAt: "2026-12-09T10:00:00.000Z" });
  await mount(
    [STUDIO, host("pi", "Raspberry Pi 4", "offline")],
    { studio: { refuse: { code: "Timeout", message: "no answer" } } },
    { status: DEV_APP }
  );

  const last = card("Last report").textContent;
  expect(last).toContain("Couldn’t read the last report from Vega Studio, Raspberry Pi 4");
  expect(last).toContain("No report to show");
  expect(last).not.toContain("Nothing has left any host yet");
});

test("Reset IDs confirms in place, cancels with esc, and then replaces each host's IDs", async () => {
  useChoice(fake, { noticeDismissedAt: "2026-12-09T10:00:00.000Z" });
  fake.answerOk("telemetry.resetInstallationIds", {
    ids: [
      { processKind: "daemon", installationId: id("b204"), createdAt: "2026-12-09T15:00:00.000Z" },
    ],
  });
  await mount(
    [STUDIO, PI],
    { studio: { ids: ["3f9a"] }, pi: { status: DNT } },
    { status: DEV_APP }
  );
  const ids = () => within(card("Installation IDs"));

  expect(card("Installation IDs").textContent).toContain("3f9a…3f9a");
  fireEvent.click(ids().getByRole("button", { name: "Reset IDs" }));
  expect(card("Installation IDs").textContent).toContain("New IDs on 1 host");
  fireEvent.keyDown(ids().getByRole("button", { name: "Cancel" }), { key: "Escape" });
  expect(ids().queryByRole("button", { name: "Cancel" })).toBeNull();
  expect(fake.sent("telemetry.resetInstallationIds")).toEqual([]);

  fireEvent.click(ids().getByRole("button", { name: "Reset IDs" }));
  await act(async () =>
    fireEvent.click(ids().getAllByRole("button", { name: "Reset IDs" }).at(-1)!)
  );

  expect(fake.sent("telemetry.resetInstallationIds")).toEqual([{ hostKey: "studio" }]);
  expect(card("Installation IDs").textContent).toContain("b204…b204");
});

test("Reset IDs closes its confirm when the last Host it would reset drops", async () => {
  useChoice(fake, { noticeDismissedAt: "2026-12-09T10:00:00.000Z" });
  const { store } = await mount([STUDIO], { studio: { ids: ["3f9a"] } }, { status: DEV_APP });
  const ids = () => within(card("Installation IDs"));

  fireEvent.click(ids().getByRole("button", { name: "Reset IDs" }));
  expect(ids().getByRole("button", { name: "Cancel" })).toBeTruthy();
  await act(async () => store.setState({ hosts: [host("studio", "Vega Studio", "reconnecting")] }));

  expect(ids().queryByRole("button", { name: "Cancel" })).toBeNull();
  expect(ids().getByRole("button", { name: "Reset IDs" })).toHaveProperty("disabled", true);
  expect(card("Installation IDs").textContent).not.toContain("New IDs on");
  expect(fake.sent("telemetry.resetInstallationIds")).toEqual([]);
});

test("This Mac · app shows the app's own Installation ID, and Reset IDs replaces it with the hosts'", async () => {
  useChoice(fake, { noticeDismissedAt: "2026-12-09T10:00:00.000Z" });
  fakeDaemons(fake, { studio: { ids: ["3f9a"] } });
  fakeApp(fake, { status: status(), ids: ["c11e"] });
  fake.answerOk("telemetry.resetInstallationIds", {
    ids: [
      { processKind: "daemon", installationId: id("b204"), createdAt: "2026-12-09T15:00:00.000Z" },
    ],
  });
  fake.answerOk("telemetry.client.resetInstallationIds", {
    ids: [
      { processKind: "client", installationId: id("d00d"), createdAt: "2026-12-09T15:00:00.000Z" },
    ],
  });
  await mountWith([STUDIO], <TelemetryPage />);
  const ids = () => within(card("Installation IDs"));

  expect(ids().getByText("This Mac · app")).toBeTruthy();
  expect(card("Installation IDs").textContent).toContain("c11e…c11e");

  fireEvent.click(ids().getByRole("button", { name: "Reset IDs" }));
  expect(card("Installation IDs").textContent).toContain("New IDs on 1 host and this app");
  await act(async () =>
    fireEvent.click(ids().getAllByRole("button", { name: "Reset IDs" }).at(-1)!)
  );

  expect(fake.sent("telemetry.client.resetInstallationIds")).toEqual([{}]);
  expect(fake.sent("telemetry.resetInstallationIds")).toEqual([{ hostKey: "studio" }]);
  expect(card("Installation IDs").textContent).toContain("d00d…d00d");
  expect(card("Installation IDs").textContent).toContain("b204…b204");
});

test("in a development build the app's row says it sends nothing, and only hosts are reset", async () => {
  useChoice(fake, { noticeDismissedAt: "2026-12-09T10:00:00.000Z" });
  fakeDaemons(fake, { studio: { ids: ["3f9a"] } });
  fakeApp(fake, { status: DEV_APP, ids: [] });
  await mountWith([STUDIO], <TelemetryPage />);

  expect(card("Installation IDs").textContent).toContain(
    "This Mac · appNot sent · a development build"
  );
  fireEvent.click(within(card("Installation IDs")).getByRole("button", { name: "Reset IDs" }));
  expect(card("Installation IDs").textContent).toContain("New IDs on 1 host;");
});

test("Every metric opens the generated table on the Product telemetry docs page", async () => {
  useChoice(fake);
  await mount([STUDIO], {});

  fireEvent.click(within(card("What's sent")).getByRole("button", { name: "Every metric" }));

  expect(fake.sent("shell.openExternal")).toEqual([
    { url: "https://polaris.lux.dev/docs/product-telemetry#every-metric" },
  ]);
});
