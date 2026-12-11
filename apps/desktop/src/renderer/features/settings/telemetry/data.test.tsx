import "../../../test/dom.testing.ts";
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Result } from "../../../../shared/api.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { loadHostTelemetry, resetTelemetry, useTelemetryHosts } from "./data.ts";
import { fakeApp, host, mountWith, status } from "./fixtures.testing.tsx";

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

const Kind = () => {
  const [first] = useTelemetryHosts();

  return <p data-testid="kind">{first?.telemetry.kind}</p>;
};

const kind = () => screen.getByTestId("kind").textContent;

describe("Product telemetry, each Host's row (13-2)", () => {
  test("a Host that drops while its reads are out stays Reconnecting when they answer late", async () => {
    const { store } = await mountWith([host("mac", "Mac Studio")], <Kind />);

    expect(kind()).toBe("loading");
    await act(async () => store.setState({ hosts: [host("mac", "Mac Studio", "reconnecting")] }));
    expect(kind()).toBe("reconnecting");

    await act(async () => held.shift()?.({ ok: true, value: status() }));

    expect(kind()).toBe("reconnecting");
  });

  test("of two loads for one Host, the older answering last doesn't win", async () => {
    await mountWith([host("mac", "Mac Studio")], <Kind />);
    const second = loadHostTelemetry("mac");

    await act(async () => held[1]?.({ ok: true, value: status({ state: "sending" }) }));
    await act(async () => second);
    await act(async () =>
      held[0]?.({ ok: false, error: { code: "Timeout", message: "Couldn't read status" } })
    );

    expect(kind()).toBe("ready");
  });

  test("a reload that starts after the Host dropped leaves the row Reconnecting", async () => {
    const { store } = await mountWith([host("mac", "Mac Studio")], <Kind />);

    await act(async () => store.setState({ hosts: [host("mac", "Mac Studio", "reconnecting")] }));
    const late = loadHostTelemetry("mac");

    for (const answer of held.splice(0))
      await act(async () => answer({ ok: true, value: status() }));
    await act(async () => late);

    expect(kind()).toBe("reconnecting");
  });
});
