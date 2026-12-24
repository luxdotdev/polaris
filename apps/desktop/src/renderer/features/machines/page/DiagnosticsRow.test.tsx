import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { Capability } from "@polaris/protocol";
import type { ConnectionStatusView, MachineView, PolarisApi } from "../../../../shared/api.ts";
import { standInBridge } from "../../bridge.ts";
import { DiagnosticsRow } from "./DiagnosticsRow.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const status = (
  state: ConnectionStatusView["state"],
  capabilities: ReadonlyArray<Capability>
): ConnectionStatusView => ({
  state,
  failure: null,
  attempt: 1,
  since: 0,
  nextAttemptAt: null,
  host: null,
  capabilities,
  epoch: 0,
  latencyMs: null,
  lastSeenAt: null,
});

const machine = (view: ConnectionStatusView): MachineView => ({
  daemon: null,
  key: "studio",
  kind: "ssh",
  label: "Vega Studio",
  colour: null,
  alias: "studio",
  target: null,
  enabled: true,
  forwardAgent: false,
  remoteCommand: null,
  status: view,
  install: null,
});

const exportButton = () => screen.getByRole("button", { name: /^Export/ });

test.each([
  ["a host that isn't connected", status("offline", []), "Connect to this host to export"],
  ["an older daemon", status("connected", []), "Update this host's daemon to export"],
])("%s can't export, and says why", (_, view, caption) => {
  render(<DiagnosticsRow machine={machine(view)} />);

  expect(exportButton().hasAttribute("disabled")).toBe(true);
  expect(screen.getByText(caption)).not.toBeNull();
});

test("exporting asks main for that host's bundle, then names the saved zip", async () => {
  const asked: Array<unknown> = [];
  let answer: (() => void) | null = null;

  const bridge: PolarisApi = {
    request: (method, input) => {
      asked.push([method, input]);

      return new Promise((resolve) => {
        const value = {
          path: "/tmp/x.zip",
          fileName: "polaris-diagnostics-vega-studio.zip",
          files: [],
          turns: 3,
        };

        // SAFETY: the value is `diagnostics.export`'s output, the only request this row makes.
        answer = () => resolve({ ok: true, value } as never);
      });
    },
    subscribe: () => () => undefined,
    onAppEvent: () => () => undefined,
  };

  standInBridge(bridge);

  render(<DiagnosticsRow machine={machine(status("connected", ["host.diagnostics"]))} />);
  fireEvent.click(exportButton());

  expect(exportButton().textContent).toBe("Exporting…");
  expect(exportButton().hasAttribute("disabled")).toBe(true);
  expect(asked).toEqual([["diagnostics.export", { hostKey: "studio" }]]);

  await act(async () => {
    answer?.();
    await Promise.resolve();
  });

  expect(exportButton().textContent).toBe("Export…");
  expect(screen.getByText("Saved polaris-diagnostics-vega-studio.zip")).not.toBeNull();
});
