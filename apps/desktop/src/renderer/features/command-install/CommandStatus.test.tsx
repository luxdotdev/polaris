import "../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { CommandInstallView } from "../../../shared/commandInstall.ts";
import type { PolarisApi, Result } from "../../../shared/api.ts";
import { standInBridge } from "../bridge.ts";
import { CommandInstallCard } from "./CommandInstall.tsx";
import { resetCommandInstall } from "./store.ts";

beforeEach(resetCommandInstall);

afterEach(() => {
  cleanup();
  standInBridge(null);
  resetCommandInstall();
});

const VIEW: CommandInstallView = {
  supported: true,
  available: true,
  dismissed: false,
  links: [
    { location: "user", path: "/fixture/.local/bin/polaris", state: "absent", onPath: false },
  ],
};

/** A bridge whose `commandInstall.get` answers each read from `reads`, in turn. */
const bridge = (reads: Array<Result<CommandInstallView>>) => {
  const api: PolarisApi = {
    // SAFETY: the card requests only commandInstall.get here.
    request: () => Promise.resolve(reads.shift() ?? { ok: true, value: VIEW }) as never,
    subscribe: () => () => {},
    onAppEvent: () => () => {},
  };

  standInBridge(api);
};

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

describe("Settings → About → Command line (01-5)", () => {
  test("a first read that fails says so with Retry, never 'Reading…' beside the failure", async () => {
    bridge([{ ok: false, error: { code: "Failed", message: "Couldn't read the command" } }]);
    render(<CommandInstallCard />);
    await settle();

    expect(screen.queryByText("Reading command installation…")).toBeNull();
    expect(screen.getByText("Couldn't read the command")).not.toBeNull();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry" })));
    await settle();

    expect(screen.queryByText("Couldn't read the command")).toBeNull();
    expect(screen.getByRole("button", { name: "Install" })).not.toBeNull();
  });

  test("PATH instructions show only for an installed command", async () => {
    bridge([]);
    render(<CommandInstallCard />);
    await settle();

    expect(screen.getByRole("button", { name: "Install" })).not.toBeNull();
    expect(screen.queryByText(/to PATH/)).toBeNull();
  });
});
