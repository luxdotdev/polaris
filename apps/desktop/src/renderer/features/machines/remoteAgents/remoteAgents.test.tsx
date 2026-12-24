import "../../../test/dom.testing.ts";
import { dismissToast, Toaster } from "@polaris/ui";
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
  // Sonner replays toasts still active to the next file's Toaster.
  dismissToast();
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
  // The host answers each read with what it held when asked; only the second read is held back.
  let held: RemoteAgentsView = { ...ON, connected: false };
  let release: (() => void) | null = null;
  let reads = 0;
  fake.answer("remoteAgents.status", () => {
    reads += 1;
    const asked = held;

    if (reads !== 2) return { ok: true, value: asked };

    return new Promise((resolve) => {
      release = () => resolve({ ok: true, value: asked });
    });
  });
  fake.answer("remoteAgents.setGrant", ({ grant, permissionMode }) => {
    held = { ...held, grant, permissionMode };

    return { ok: true, value: held };
  });
  render(<RemoteAgents hostKey="studio" online pollMs={5} />);
  await signedIn();

  const turns = () => screen.getByRole("switch", { name: "Send turns" });
  await waitFor(() => expect(line()).toContain("On · connecting…"));
  await waitFor(() => expect(release).not.toBeNull());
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

test("a Grant change waits for this visit's read: it never writes back the view an earlier visit cached (V-341)", async () => {
  const tightened: RemoteAgentsView = { ...ON, grant: ["read"], permissionMode: "plan" };
  let reads = 0;
  let release: (() => void) | null = null;
  fake.answer("remoteAgents.status", () => {
    reads += 1;

    if (reads === 1) return { ok: true, value: ON };

    if (reads > 2) return { ok: true, value: tightened };

    return new Promise((resolve) => {
      release = () => resolve({ ok: true, value: tightened });
    });
  });
  fake.answer("remoteAgents.setGrant", ({ grant, permissionMode }) => ({
    ok: true,
    value: { ...tightened, grant, permissionMode },
  }));

  const first = render(<RemoteAgents hostKey="studio" online />);
  await signedIn();
  await waitFor(() => expect(line()).toContain("On · 2 agents"));
  first.unmount();

  render(<RemoteAgents hostKey="studio" online />);
  await signedIn();
  await waitFor(() => expect(release).not.toBeNull());
  const turns = () => screen.getByRole("switch", { name: "Send turns" });
  fireEvent.click(turns());
  expect(fake.sent("remoteAgents.setGrant")).toEqual([]);

  await act(async () => {
    release?.();
    await Promise.resolve();
  });
  await waitFor(() => expect(turns().hasAttribute("disabled")).toBe(false));
  fireEvent.click(turns());

  await waitFor(() =>
    expect(fake.sent("remoteAgents.setGrant")).toEqual([
      {
        hostKey: "studio",
        grant: ["read", "turn"],
        permissionMode: "plan",
        expected: { grant: ["read"], permissionMode: "plan" },
      },
    ])
  );
});

test("a page left open writes a Grant only over the one the host holds now, and shows a change made elsewhere (V-341)", async () => {
  const tightened: RemoteAgentsView = { ...ON, grant: ["read"], permissionMode: "plan" };
  let held: RemoteAgentsView = ON;
  fake.answer("remoteAgents.status", () => ({ ok: true, value: held }));
  fake.answer("remoteAgents.setGrant", ({ grant, permissionMode }) => {
    held = { ...held, grant, permissionMode };

    return { ok: true, value: held };
  });
  render(<RemoteAgents hostKey="studio" online />);
  await signedIn();
  await waitFor(() => expect(line()).toContain("On · 2 agents"));
  const turns = () => screen.getByRole("switch", { name: "Send turns" });
  await waitFor(() => expect(turns().hasAttribute("disabled")).toBe(false));

  // Another Desktop App tightens the Grant while this page stays open on the old read.
  held = tightened;
  fireEvent.click(turns());

  await waitFor(() => expect(turns().getAttribute("aria-checked")).toBe("false"));
  expect(fake.sent("remoteAgents.setGrant")).toEqual([]);
  expect(held).toEqual(tightened);
  expect(
    screen.getByRole("switch", { name: "Start agent sessions" }).getAttribute("aria-checked")
  ).toBe("false");

  // Chosen again over what the host holds now, it is written.
  await waitFor(() => expect(turns().hasAttribute("disabled")).toBe(false));
  fireEvent.click(turns());
  await waitFor(() =>
    expect(fake.sent("remoteAgents.setGrant")).toEqual([
      {
        hostKey: "studio",
        grant: ["read", "turn"],
        permissionMode: "plan",
        expected: { grant: ["read"], permissionMode: "plan" },
      },
    ])
  );
});

test("a Grant changed elsewhere between the read and the write is shown, not overwritten (V-341)", async () => {
  const tightened: RemoteAgentsView = { ...ON, grant: ["read"], permissionMode: "plan" };
  fake.answerOk("remoteAgents.status", ON);
  // The host compared `expected` as it wrote, and answers with what another app had just set.
  fake.answer("remoteAgents.setGrant", ({ grant, expected }) => ({
    ok: true,
    value: expected.grant.length === tightened.grant.length ? { ...tightened, grant } : tightened,
  }));
  render(
    <>
      <RemoteAgents hostKey="studio" online />
      <Toaster />
    </>
  );
  await signedIn();
  const turns = () => screen.getByRole("switch", { name: "Send turns" });
  await waitFor(() => expect(turns().hasAttribute("disabled")).toBe(false));
  fireEvent.click(turns());

  await waitFor(() =>
    expect(
      screen.getByRole("switch", { name: "Start agent sessions" }).getAttribute("aria-checked")
    ).toBe("false")
  );
  expect(await screen.findByText(/The grant changed on this host/)).toBeDefined();
});
