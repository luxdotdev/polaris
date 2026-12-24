import "../../../test/dom.testing.ts";
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { HostView, Result } from "../../../../shared/api.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import {
  loadHostTelemetry,
  resetInstallationIds,
  resetTelemetry,
  telemetryRow,
  useTelemetryHosts,
} from "./data.ts";
import { fakeApp, host, mountWith, status } from "./fixtures.testing.tsx";
import type { TelemetryHost } from "./model.ts";

let fake: FakeBridge;

/** Each `telemetry.status` for a Host, held until the test answers it. */
let held: Array<(r: Result<ReturnType<typeof status>>) => void>;

beforeEach(() => {
  fake = installFakeBridge();
  fakeApp(fake);
  held = [];
  fake.answer("telemetry.status", () => new Promise((answer) => held.push(answer)));
  fake.answerOk("telemetry.lastReport", null);
  fake.answerOk("telemetry.installationIds", { ids: [] });
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  resetTelemetry();
});

/** Every kind the row rendered, first frame included. */
let frames: Array<string | undefined>;

beforeEach(() => {
  frames = [];
});

const Kind = () => {
  const [first] = useTelemetryHosts();

  frames.push(first?.telemetry.kind);

  return <p data-testid="kind">{first?.telemetry.kind}</p>;
};

const onEpoch = (view: HostView, epoch: number): HostView => ({
  ...view,
  status: { ...view.status, epoch },
});

const MAC: TelemetryHost = {
  key: "mac",
  name: "Vega Studio",
  colour: "#8FB0E8",
  telemetry: { kind: "loading" },
};

const kind = () => screen.getByTestId("kind").textContent;

describe("Product telemetry, each Host's row (13-2)", () => {
  test("a Host that drops while its reads are out stays Reconnecting when they answer late", async () => {
    const { store } = await mountWith([host("mac", "Vega Studio")], <Kind />);

    expect(kind()).toBe("loading");
    await act(async () => store.setState({ hosts: [host("mac", "Vega Studio", "reconnecting")] }));
    expect(kind()).toBe("reconnecting");

    await act(async () => held.shift()?.({ ok: true, value: status() }));

    expect(kind()).toBe("reconnecting");
  });

  test("of two loads for one Host, the older answering last doesn't win", async () => {
    await mountWith([host("mac", "Vega Studio")], <Kind />);
    const second = loadHostTelemetry("mac");

    await act(async () => held[1]?.({ ok: true, value: status({ state: "sending" }) }));
    await act(async () => second);
    await act(async () =>
      held[0]?.({ ok: false, error: { code: "Timeout", message: "Couldn't read status" } })
    );

    expect(kind()).toBe("ready");
  });

  test("a reload that starts after the Host dropped leaves the row Reconnecting", async () => {
    const { store } = await mountWith([host("mac", "Vega Studio")], <Kind />);

    await act(async () => store.setState({ hosts: [host("mac", "Vega Studio", "reconnecting")] }));
    const late = loadHostTelemetry("mac");

    for (const answer of held.splice(0))
      await act(async () => answer({ ok: true, value: status() }));
    await act(async () => late);

    expect(kind()).toBe("reconnecting");
  });
});

describe("Product telemetry, a reset racing a reconnect (13-2)", () => {
  test("a reset that lands after the Host reconnected leaves the new connection's read to answer", async () => {
    let answerReset: (r: Result<{ ids: [] }>) => void = () => undefined;
    fake.answer("telemetry.resetInstallationIds", () => new Promise((r) => (answerReset = r)));
    const { store } = await mountWith([host("mac", "Vega Studio")], <Kind />);

    await act(async () => held.shift()?.({ ok: true, value: status() }));
    expect(kind()).toBe("ready");
    const reset = resetInstallationIds([MAC]);

    await act(async () => store.setState({ hosts: [host("mac", "Vega Studio", "reconnecting")] }));
    await act(async () => store.setState({ hosts: [onEpoch(host("mac", "Vega Studio"), 2)] }));
    expect(kind()).toBe("loading");

    await act(async () => answerReset({ ok: true, value: { ids: [] } }));
    await act(async () => reset);

    for (const answer of held.splice(0))
      await act(async () => answer({ ok: true, value: status() }));

    expect(kind()).toBe("ready");
  });

  test("a reset whose request fails outright names the Host instead of throwing", async () => {
    fake.answer("telemetry.resetInstallationIds", () => Promise.reject(new Error("bridge gone")));
    await mountWith([host("mac", "Vega Studio")], <Kind />);

    expect(await resetInstallationIds([MAC])).toEqual(["Vega Studio: bridge gone"]);
  });
});

describe("Product telemetry, reads that fail or outlive the page (13-2)", () => {
  test("a read whose request fails outright says so instead of loading forever", async () => {
    fake.answer("telemetry.status", () => Promise.reject(new Error("bridge gone")));
    await mountWith([host("mac", "Vega Studio")], <Kind />);

    expect(kind()).toBe("failed");
  });

  test("a read that answers after the page closed writes nothing", async () => {
    const { unmount } = await mountWith([host("mac", "Vega Studio")], <Kind />);

    unmount();
    await act(async () => held.shift()?.({ ok: true, value: status() }));

    expect(telemetryRow("mac")?.kind).not.toBe("ready");
  });

  test("with the page closed, a reload asks no Host", async () => {
    const { unmount } = await mountWith([host("mac", "Vega Studio")], <Kind />);

    unmount();
    const before = fake.sent("telemetry.status").length;
    await act(async () => loadHostTelemetry("mac"));

    expect(fake.sent("telemetry.status").length).toBe(before);
  });

  test("a Host that is away when the page opens never shows as loading", async () => {
    await mountWith([host("mac", "Vega Studio", "reconnecting")], <Kind />);

    expect(frames).not.toContain("loading");
    expect(kind()).toBe("reconnecting");
  });
});
