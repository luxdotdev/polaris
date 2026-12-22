import "../../../test/dom.testing.ts";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PolarisApi } from "../../../../shared/api.ts";
import { standInBridge } from "../../bridge.ts";
import { closeTab } from "../../terminal/actions.ts";
import { putTab } from "../../terminal/model/tabs.ts";
import { drawerKey, drawers, updateDrawer } from "../../terminal/store.ts";
import { uiKey } from "../state.ts";
import { useOutputShown } from "./actions.ts";
import { CLOSED } from "./memory.ts";
import { restoreOutput } from "./open.ts";

const place = { hostKey: "mac", workspaceId: "w-kept" };

const Lane = ({ sessionId }: { readonly sessionId: string }) => (
  <div data-testid={`lane-${sessionId}`}>{useOutputShown(place, sessionId) ? "panel" : "rail"}</div>
);

const shown = (sessionId: string) => {
  const view = render(<Lane sessionId={sessionId} />);
  const text = view.getByTestId(`lane-${sessionId}`).textContent;

  view.unmount();

  return text;
};

beforeEach(() => {
  drawers.setState({}, true);
  updateDrawer(drawerKey(place.hostKey, place.workspaceId), (d) => ({
    ...putTab(d, {
      key: "shell",
      title: "polaris",
      cwd: "/home/me/polaris",
      argv: null,
      sessionId: null,
      terminalId: "t-1",
      status: { kind: "live" },
    }),
    open: true,
  }));
  standInBridge({
    // SAFETY: closing a tab ignores the `terminal.close` answer.
    request: () => Promise.resolve({ ok: true, value: null }) as never,
    subscribe: () => () => undefined,
    onAppEvent: () => () => undefined,
  } satisfies PolarisApi);
});

afterEach(() => {
  cleanup();
  drawers.setState({}, true);
  restoreOutput(uiKey(place.hostKey, "on-screen"), CLOSED);
  standInBridge(null);
});

test("closing the terminal under a session's Output keeps it open there, not in every session (ENG-1159)", () => {
  const view = render(<Lane sessionId="on-screen" />);

  expect(view.getByTestId("lane-on-screen").textContent).toBe("panel");
  act(() => closeTab(place, "shell"));
  expect(view.getByTestId("lane-on-screen").textContent).toBe("panel");
  view.unmount();

  expect(shown("other")).toBe("rail");
  expect(shown("on-screen")).toBe("panel");
});
