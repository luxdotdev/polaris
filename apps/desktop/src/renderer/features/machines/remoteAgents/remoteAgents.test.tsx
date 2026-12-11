import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { RemoteAgentsView } from "../../../../shared/remoteAgentsContract.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { RemoteAgents, resetRemoteAgents } from "./index.tsx";
import { phaseOf } from "./model.ts";
import { ACCOUNT, accountsOf, BASE, NOW, OFF, ON } from "./preview/fixtures.ts";
import { RemoteAgentsRow } from "./RemoteAgentsRow.tsx";

let fake: FakeBridge;

beforeEach(() => {
  resetRemoteAgents();
  fake = installFakeBridge();
});

afterEach(() => {
  cleanup();
  resetRemoteAgents();
  standInBridge(null);
});

const signedIn = () =>
  act(async () => {
    fake.feeds("accounts").forEach((f) => f.listener.items([accountsOf([ACCOUNT])]));
    await Promise.resolve();
  });

const line = () => screen.getByTestId("remote-agents").textContent ?? "";

test("a status read the host refuses says so with Retry, never Checking… for good", async () => {
  fake.refuse("remoteAgents.status", { code: "Unavailable", message: "host not connected" });
  render(<RemoteAgents hostKey="studio" online />);
  await signedIn();

  await waitFor(() => expect(line()).toContain("Couldn't check"));
  expect(line()).toContain("host not connected");

  fake.answerOk("remoteAgents.status", OFF);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(line()).toContain("Off · as octocat"));
});

test("a read sent before a Grant change that answers after it never puts the old Grant back", async () => {
  const connecting: RemoteAgentsView = { ...ON, connected: false };
  let release: (() => void) | null = null;
  let reads = 0;
  fake.answer("remoteAgents.status", () => {
    reads += 1;

    if (reads === 1) return { ok: true, value: connecting };

    return new Promise((resolve) => {
      release = () => resolve({ ok: true, value: connecting });
    });
  });
  fake.answer("remoteAgents.setGrant", ({ grant, permissionMode }) => ({
    ok: true,
    value: { ...connecting, grant, permissionMode },
  }));
  render(<RemoteAgents hostKey="studio" online pollMs={5} />);
  await signedIn();

  const turns = () => screen.getByRole("switch", { name: "Send turns" });
  await waitFor(() => expect(line()).toContain("On · connecting…"));
  await waitFor(() => expect(release).not.toBeNull(), { timeout: 3000 });
  fireEvent.click(turns());
  await waitFor(() => expect(turns().getAttribute("aria-checked")).toBe("true"));

  await act(async () => {
    release?.();
    await Promise.resolve();
  });
  expect(turns().getAttribute("aria-checked")).toBe("true");
});

test("offline after being on, the agents show as last seen, with nothing to revoke", () => {
  const html = renderToStaticMarkup(
    <RemoteAgentsRow
      phase={phaseOf({ ...BASE, online: false, view: ON })}
      choice={{ grant: ON.grant, permissionMode: ON.permissionMode }}
      busy={false}
      now={NOW}
      onSwitch={() => undefined}
      onChoice={() => undefined}
      onSignIn={() => undefined}
      onRevoke={() => undefined}
      onRetry={() => undefined}
    />
  );

  expect(html).toContain("On · host offline");
  expect(html).toContain("Claude");
  expect(html).not.toContain(">Revoke<");
});
