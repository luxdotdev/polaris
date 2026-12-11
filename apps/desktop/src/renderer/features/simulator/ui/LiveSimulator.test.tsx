import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { SessionId, Simulator, SimulatorAttachItem } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { useRef, useState } from "react";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { SimulatorStreamHandle } from "../SimulatorStream.tsx";
import { LiveSimulator } from "./LiveSimulator.tsx";

const device = new Simulator({
  id: "pixel-9",
  platform: "android",
  name: "Pixel 9",
  osVersion: "Android 16",
  state: "Booted",
  bootedByPolaris: false,
});

/** The pane's restart as `usePaneActions` does it: a new epoch, restarting until Attached. */
const Pane = () => {
  const [epoch, setEpoch] = useState(0);
  const [restarting, setRestarting] = useState(false);
  const stream = useRef<SimulatorStreamHandle>(null);

  return (
    <TooltipProvider>
      <LiveSimulator
        hostKey="host-a"
        sessionId={SessionId.make("session-a")}
        hostLabel="Studio"
        local={false}
        device={device}
        epoch={epoch}
        restarting={restarting}
        onRestart={() => {
          setRestarting(true);
          setEpoch((e) => e + 1);
        }}
        onLive={() => undefined}
        onAttached={() => setRestarting(false)}
        streamRef={stream}
      />
    </TooltipProvider>
  );
};

let bridge: FakeBridge;

beforeEach(() => {
  jest.useFakeTimers();
  bridge = installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  jest.useRealTimers();
});

const attachAt = (index: number, port: number, token: string) =>
  act(() =>
    bridge
      .feeds("simulator.attach")
      [index]!.listener.items([SimulatorAttachItem.cases.Attached.make({ port, token })])
  );

/** Closes the newest input socket, then lets the stream's retry timer run. */
const dropSocket = () =>
  act(() => {
    bridge.feeds("simulator.socket").at(-1)!.listener.end?.({
      code: "Unavailable",
      message: "The hub went away.",
    });
    jest.advanceTimersByTime(8_000);
  });

test("Restart brings a failed stream back: the pane leaves Failed and streams again (14-9)", () => {
  render(<Pane />);
  attachAt(0, 41_000, "token-a");

  // Five retries, then the sixth drop fails the stream (connection.ts RETRY_MS).
  for (let drop = 0; drop < 6; drop++) dropSocket();
  expect(screen.getByTestId("simulator-failed")).not.toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  attachAt(1, 41_001, "token-b");

  expect(screen.queryByTestId("simulator-failed")).toBeNull();
  expect(screen.getByTestId("simulator-live")).not.toBeNull();
  expect(bridge.feeds("simulator.socket").at(-1)!.input.port).toBe(41_001);
});
