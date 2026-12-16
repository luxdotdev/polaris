import { afterEach, expect, jest, mock, test } from "bun:test";
import type { ConnectionState } from "@polaris/protocol";
import { asideSheetOf } from "../aside/sheetView.ts";
import { snapshot, turn } from "./daemon.testing.ts";
import { applySessionItem } from "./fold.ts";
import { STOPPED_COMPOSER, ThreadLine } from "./threadView.ts";
import { fakeReact, mount } from "../newSession/hookHarness.testing.ts";
import { expand, mockNative, texts } from "../settings/telemetry/render.testing.ts";

mockNative();

void mock.module("react", () => fakeReact);

void mock.module("../composer/ControlRow.tsx", () => ({
  SendButton: "SendButton",
  Chevron: "Chevron",
  ContextRing: "ContextRing",
  ModelChip: "ModelChip",
  QuietChip: "QuietChip",
  SubagentMoons: "SubagentMoons",
}));

void mock.module("../motion/index.ts", () => ({ haptics: {} }));

void mock.module("../sheet/index.tsx", () => ({
  FormSheet: "Sheet",
  SheetHeader: "Header",
  StatusFooter: "Footer",
  SheetKicker: "Kicker",
  Well: "Well",
}));

void mock.module("../aside/Exchange.tsx", () => ({ Exchange: "Exchange", Pending: "Pending" }));

const { AsideSheet } = await import("../aside/AsideSheet.tsx");

const { AwayLine } = await import("../states/thread.tsx");

const { useThreadConnection } = await import("./useThreadConnection.ts");

const { RECONNECT_GRACE_MS } = await import("../runtime/useAfter.ts");

const noop = () => undefined;

afterEach(() => {
  jest.useRealTimers();
});

test("a Host coming back reveals a stopped feed, not a live Working session", () => {
  let state: ConnectionState = "offline";
  let notify: () => void = noop;

  const host = {
    name: "garden-pi.local",
    status: () => ({ state }),
    subscribe: (listener: () => void) => {
      notify = listener;

      return noop;
    },
  };

  const fold = applySessionItem(null, snapshot([{ turn: turn(0) }], { state: "working" }));
  const failure = "This session's feed stopped";
  const screen = mount(() => useThreadConnection(host, fold, failure));

  expect(screen.current().line).toBe("garden-pi offline");
  state = "connected";
  notify();
  expect(screen.current().view).toMatchObject({
    line: ThreadLine.Stopped({ reason: failure }),
    blocked: STOPPED_COMPOSER,
    working: false,
  });
});

test("cold open, thread and Aside follow status changes even when live stays null", () => {
  jest.useFakeTimers();
  let state: ConnectionState = "offline";
  let notify: () => void = noop;

  const host = {
    name: "garden-pi.local",
    status: () => ({ state }),
    subscribe: (listener: () => void) => {
      notify = listener;

      return noop;
    },
  };

  const screen = mount(() => {
    const { label, line, openingText } = useThreadConnection(host, null, null);

    const view = { open: null, earlier: [], answering: null };

    const aside = AsideSheet({
      open: true,
      host: host.name,
      awayLabel: label,
      sessionHarness: "claude",
      view,
      sheet: asideSheetOf({ view, asking: null, failure: null, draft: "", away: label !== null }),
      draft: "",
      earlierShown: false,
      onEarlier: noop,
      onAsk: noop,
      onBringIn: noop,
      onClose: noop,
      onStop: noop,
      onType: noop,
      onClear: noop,
    });

    return {
      opening: openingText,
      thread: line === null ? [] : texts(AwayLine({ label: line, onRetry: noop })),
      aside: texts(expand(aside)).filter((text) => text.includes("garden-pi")),
    };
  });

  for (const [connection, label] of [
    ["offline", "garden-pi offline"],
    ["reconnecting", "garden-pi reconnecting"],
    ["needs-attention", "garden-pi needs attention"],
    ["connected", null],
  ] as const) {
    state = connection;
    notify();
    expect(screen.current()).toEqual({
      opening: label ?? "Opening the agent session…",
      thread: label === null || connection === "reconnecting" ? [] : [label],
      aside: label === null ? [] : [label],
    });

    if (connection === "reconnecting") {
      jest.advanceTimersByTime(RECONNECT_GRACE_MS);
      expect(screen.current().thread).toEqual([label]);
    }
  }
});
