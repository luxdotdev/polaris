import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { SessionId, Simulator, SimulatorAttachItem } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { useRef, useState } from "react";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { SimulatorStreamHandle } from "../SimulatorStream.tsx";
import type { SimulatorSocketMessage } from "../../../../shared/simulatorContract.ts";
import { AVCC, installVideoDecoder, IOS_SAYS } from "../connection.testing.ts";
import { LiveSimulator, Streaming } from "./LiveSimulator.tsx";
import { Overlay } from "./liveView.ts";

const device = new Simulator({
  id: "pixel-9",
  platform: "android",
  name: "Pixel 9",
  osVersion: "Android 16",
  state: "Booted",
  bootedByPolaris: false,
});

/** The pane's restart as `usePaneActions` does it: a new epoch, restarting until Attached. */
const Pane = ({ device: shownDevice = device }: { readonly device?: Simulator }) => {
  const [epoch, setEpoch] = useState(0);
  const [restarting, setRestarting] = useState(false);
  const stream = useRef<SimulatorStreamHandle>(null);

  const restart = () => {
    setRestarting(true);
    setEpoch((e) => e + 1);
  };

  return (
    <TooltipProvider>
      <button type="button" onClick={restart}>
        Restart from the toolbar
      </button>
      <LiveSimulator
        hostKey="host-a"
        sessionId={SessionId.make("session-a")}
        hostLabel="Studio"
        local={false}
        device={shownDevice}
        epoch={epoch}
        restarting={restarting}
        onRestart={restart}
        onLive={() => undefined}
        onAttached={() => setRestarting(false)}
        streamRef={stream}
      />
    </TooltipProvider>
  );
};

let bridge: FakeBridge;

let codecs: ReturnType<typeof installVideoDecoder>;

beforeEach(() => {
  jest.useFakeTimers();
  bridge = installFakeBridge();
  // WebCodecs as the app has it: without, each decoder fails a microtask later, outside act.
  codecs = installVideoDecoder();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  codecs.restore();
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

  expect(screen.queryByTestId("simulator-failed") === null).toBe(true);
  expect(screen.queryByTestId("simulator-live") === null).toBe(false);
  expect(bridge.feeds("simulator.socket").at(-1)!.input.port).toBe(41_001);
});

const shown = (testId: string) => screen.queryByTestId(testId) !== null;

const sockets = () => bridge.feeds("simulator.socket").map((feed) => feed.input.port);

const failAt = (port: number, token: string) => {
  attachAt(0, port, token);

  for (let drop = 0; drop < 6; drop++) dropSocket();
  expect(shown("simulator-failed")).toBe(true);
};

test("Restart from Failed shows Starting alone and opens nothing on the old hub until it's back (14-9)", () => {
  render(<Pane />);
  failAt(41_000, "token-a");
  const before = sockets().length;

  fireEvent.click(screen.getByRole("button", { name: "Restart" }));

  expect([shown("simulator-reconnecting"), shown("simulator-live")]).toEqual([false, false]);
  expect(screen.queryByText("Starting Simulators on Studio") === null).toBe(false);
  expect(sockets().length).toBe(before);

  attachAt(1, 41_001, "token-b");

  expect(sockets().slice(before)).toEqual([41_001]);
  expect([shown("simulator-reconnecting"), shown("simulator-failed")]).toEqual([false, false]);
});

test("the old stream failing during a restart never sticks: the new hub streams (14-9)", () => {
  render(<Pane />);
  attachAt(0, 41_000, "token-a");

  fireEvent.click(screen.getByRole("button", { name: "Restart from the toolbar" }));

  for (let drop = 0; drop < 6; drop++) dropSocket();

  expect(shown("simulator-failed")).toBe(false);

  attachAt(1, 41_001, "token-b");

  expect([shown("simulator-failed"), shown("simulator-live")]).toEqual([false, true]);
  expect(sockets().at(-1)).toBe(41_001);
});

test("a failed stream leaves Failed when the attach comes back on a new hub by itself (14-9)", () => {
  render(<Pane />);
  failAt(41_000, "token-a");

  act(() => {
    bridge.feeds("simulator.attach")[0]!.listener.end?.(null);
    jest.advanceTimersByTime(1_000);
  });
  attachAt(1, 41_002, "token-c");

  expect([shown("simulator-failed"), shown("simulator-live")]).toEqual([false, true]);
  expect(sockets().at(-1)).toBe(41_002);
});

const iphone = new Simulator({
  id: "iphone-17",
  platform: "ios",
  name: "iPhone 17",
  osVersion: "iOS 27.0",
  state: "Booted",
  bootedByPolaris: false,
});

test("a live stream whose input stalls says so over the frame, without dimming it (14-10)", () => {
  const frameOf = (overlay: Overlay) => {
    cleanup();
    render(
      <Streaming overlay={overlay} device={iphone} hostLabel="Studio">
        <canvas data-testid="frame" />
      </Streaming>
    );

    return screen.getByTestId("frame").parentElement!.className.includes("opacity-45");
  };

  expect(frameOf(Overlay.Stalled())).toBe(false);
  expect(screen.getByTestId("simulator-input-stalled").textContent).toBe(
    "Input isn't reaching iPhone 17Taps and keys may not land"
  );
  expect(shown("simulator-reconnecting")).toBe(false);

  expect(frameOf(Overlay.Reconnecting())).toBe(true);
  expect(shown("simulator-input-stalled")).toBe(false);

  expect(frameOf(Overlay.None())).toBe(false);
  expect([shown("simulator-input-stalled"), shown("simulator-reconnecting")]).toEqual([
    false,
    false,
  ]);
});

test("a live stream whose input stalls shows the strip over an undimmed frame, and clears when input is back (14-10)", () => {
  render(<Pane device={iphone} />);
  attachAt(0, 41_000, "token-a");

  const socket = bridge.feeds("simulator.socket").at(-1)!.listener;
  const says = (message: SimulatorSocketMessage) => act(() => socket.items([message]));
  const canvas = () => screen.getByTestId("simulator-live").querySelector("canvas")!;

  act(() => {
    bridge.feeds("simulator.video").at(-1)!.listener.items([AVCC.keyframe]);
    codecs.decoders.at(-1)!.paint(390, 844);
    socket.items([{ kind: "open", socketId: "socket-a" }]);
  });
  says(IOS_SAYS.admitted);
  expect([shown("simulator-input-stalled"), canvas().dataset.dim]).toEqual([false, "false"]);

  says(IOS_SAYS.config(true));
  expect(screen.getByTestId("simulator-input-stalled").textContent).toBe(
    "Input isn't reaching iPhone 17Taps and keys may not land"
  );
  expect([canvas().dataset.dim, shown("simulator-reconnecting")]).toEqual(["false", false]);

  says(IOS_SAYS.config(false));
  expect(shown("simulator-input-stalled")).toBe(false);
});
