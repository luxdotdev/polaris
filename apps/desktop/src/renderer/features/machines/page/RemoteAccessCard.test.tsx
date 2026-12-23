import "../../../test/dom.testing.ts";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ConnectionStatusView, MachineView } from "../../../../shared/api.ts";
import type { WebAppAccessView } from "../../../../shared/webAppAccessContract.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { resetWebAppAccess } from "../../settings/webAppAccess/index.tsx";
import { webAppAccessRoutes } from "../../settings/webAppAccess/machine.ts";
import { hasRoutes, RemoteAccessCard } from "./RemoteAccessCard.tsx";

const ON: WebAppAccessView = {
  state: "on",
  connected: true,
  account: {
    issuer: "https://auth.polaris.lux.dev",
    personId: "p1",
    login: "rvale",
    serverLabel: "Polaris Cloud",
  },
  accountId: "a1",
};

const away: ConnectionStatusView = {
  state: "reconnecting",
  failure: null,
  attempt: 2,
  since: 0,
  nextAttemptAt: null,
  host: null,
  capabilities: [],
  epoch: 1,
  latencyMs: null,
  lastSeenAt: null,
};

const studio: MachineView = {
  daemon: null,
  key: "studio",
  kind: "ssh",
  label: "Vega Studio",
  colour: null,
  alias: null,
  target: null,
  enabled: true,
  forwardAgent: false,
  remoteCommand: null,
  status: away,
  install: null,
};

beforeEach(() => {
  resetWebAppAccess();
  installFakeBridge();
});

afterEach(() => {
  cleanup();
  resetWebAppAccess();
  standInBridge(null);
});

describe("the Remote access card while its host is away", () => {
  test("keeps Web App access as last seen, on and unchangeable", () => {
    webAppAccessRoutes.send("studio", { type: "read" });
    webAppAccessRoutes.send("studio", {
      type: "answered",
      attempt: webAppAccessRoutes.get("studio").context.attempt,
      view: ON,
    });

    expect(hasRoutes(studio)).toBe(true);

    const ui = render(<RemoteAccessCard machine={studio} />);
    const row = ui.getByTestId("web-app-access");

    expect(row.textContent).toContain("On · host offline");
    expect(ui.getByRole("switch", { name: "Web App access" }).hasAttribute("disabled")).toBe(true);
  });

  test("shows no row for a route it never read", () => {
    expect(hasRoutes(studio)).toBe(false);
  });
});
