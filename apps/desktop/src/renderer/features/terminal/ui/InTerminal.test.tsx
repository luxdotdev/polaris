import "../../../test/dom.testing.ts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { emptyDrawer, handoffKey, putTab, SHELL_TAB, showsInOutput } from "../model/tabs.ts";
import type { TerminalTab } from "../model/tabs.ts";
import { drawerKey, drawers, getDrawer, updateDrawer } from "../store.ts";
import { InTerminalBar } from "./InTerminal.tsx";

const session = {
  hostKey: "host-a",
  workspaceId: "workspace-a",
  sessionId: SessionId.make("session-a"),
  state: "in-terminal",
  title: "Claude Code · Fix the flaky test",
} as const;

const key = drawerKey(session.hostKey, session.workspaceId);

const tab = (k: string): TerminalTab => ({
  key: k,
  title: k,
  cwd: "/home/me/polaris",
  argv: null,
  sessionId: null,
  terminalId: `t-${k}`,
  status: { kind: "live" },
});

afterEach(() => {
  cleanup();
  drawers.setState({}, true);
});

test("Show terminal on the In terminal bar shows the hand-off tab, a tucked or closed drawer too (14-11)", () => {
  forEveryCombination({ open: [false, true], tucked: [undefined, false, true] }, (flags) => {
    const seeded = putTab(putTab(emptyDrawer, tab(SHELL_TAB)), tab(handoffKey(session.sessionId)));

    const { tucked, ...rest } = flags;
    const drawer = { ...seeded, active: SHELL_TAB, ...rest };

    updateDrawer(key, () => (tucked === undefined ? drawer : { ...drawer, tucked }));
    render(<InTerminalBar session={session} />);

    fireEvent.click(screen.getByRole("button", { name: "Show terminal" }));

    expect([showsInOutput(getDrawer(key)), getDrawer(key).active]).toEqual([
      true,
      handoffKey(session.sessionId),
    ]);
    cleanup();
  });
});
