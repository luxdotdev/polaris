import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { TooltipProvider } from "@polaris/ui";
import { afterEach, describe, expect, test } from "bun:test";
import type { PolarisAccountView } from "../../../../shared/accountsContract.ts";
import type { Phase } from "./model.ts";
import type { RecoveryView } from "./recovery.ts";
import { WebAppAccessRow, type WebAppAccessRowProps } from "./WebAppAccessRow.tsx";

const account = (id: string, login: string, cloud: boolean): PolarisAccountView => ({
  id,
  server: cloud ? "https://auth.polaris.lux.dev" : "https://accounts.example.dev",
  serverLabel: cloud ? "Polaris Cloud" : "accounts.example.dev",
  isPolarisCloud: cloud,
  login,
  name: null,
  avatar: null,
  commitEmail: `${login}@example.dev`,
  commitEmails: [],
  signedInAt: 0,
  signedOutAt: null,
});

const CLOUD = account("a1", "rvale", true);

const WORK = account("a2", "rvale-work", false);

const row = (phase: Phase, chosen: Array<string>, extra: Partial<WebAppAccessRowProps> = {}) =>
  render(
    <TooltipProvider>
      <WebAppAccessRow
        hostLabel="Vega Studio"
        phase={phase}
        accounts={[CLOUD, WORK]}
        needsPasskey={[WORK.id]}
        busy={false}
        onSwitch={() => undefined}
        onChoose={(id) => chosen.push(id)}
        onAddAccount={() => undefined}
        onAccountSettings={null}
        onRetry={() => undefined}
        onOpenApproval={() => undefined}
        onCancelApproval={() => undefined}
        recovery={null}
        {...extra}
      />
    </TooltipProvider>
  );

afterEach(cleanup);

describe("the bind menu", () => {
  test("opens on every signed-in Account, says which needs a passkey, and binds the one picked", () => {
    const chosen: Array<string> = [];

    const ui = row({ kind: "off", chosen: null, failure: null }, chosen);

    act(() => {
      fireEvent.keyDown(ui.getByRole("combobox", { name: "Polaris account" }), {
        key: "ArrowDown",
      });
    });

    expect(ui.getByText("Bind Vega Studio to")).not.toBeNull();
    expect(ui.getByText("accounts.example.dev · needs a passkey first")).not.toBeNull();

    act(() => {
      fireEvent.keyDown(ui.getByRole("option", { name: /@rvale\b.*Polaris Cloud/ }), {
        key: "Enter",
      });
    });

    expect(chosen).toEqual([CLOUD.id]);
  });

  test("stays shut while on: another Account means turning it off first", () => {
    const ui = row(
      {
        kind: "on",
        view: {
          state: "on",
          connected: true,
          account: {
            issuer: CLOUD.server,
            personId: "p1",
            login: "rvale",
            serverLabel: "Polaris Cloud",
          },
          accountId: CLOUD.id,
        },
        userAccess: true,
      },
      []
    );

    const menu = ui.getByRole("combobox", { name: "Polaris account" });

    expect(menu.textContent).toBe("@rvale · Polaris Cloud");
    expect(menu.hasAttribute("disabled")).toBe(true);
  });
});

describe("a Host bound by another desktop app", () => {
  test("names its Account although that Account isn't signed in here", () => {
    const ui = row(
      {
        kind: "on",
        view: {
          state: "on",
          connected: true,
          account: {
            issuer: "https://auth.northwind.dev",
            personId: "p9",
            login: "ops",
            serverLabel: "auth.northwind.dev",
          },
          accountId: null,
        },
        userAccess: true,
      },
      []
    );

    const menu = ui.getByRole("combobox", { name: "Polaris account" });

    expect(menu.textContent).toBe("@ops · auth.northwind.dev");
  });
});

const BOUND = {
  state: "on" as const,
  connected: true,
  account: {
    issuer: CLOUD.server,
    personId: "p1",
    login: "rvale",
    serverLabel: "Polaris Cloud",
  },
  accountId: CLOUD.id,
};

describe("waiting for the binding's passkey approval", () => {
  test("offers Account Settings again and Cancel, with the switch held on", () => {
    const calls: Array<string> = [];

    const ui = row(
      {
        kind: "approving",
        account: CLOUD,
        approval: { url: `${CLOUD.server}/account#bindHost=ab`, expiresAt: "", login: "rvale" },
      },
      [],
      {
        busy: true,
        onOpenApproval: () => calls.push("open"),
        onCancelApproval: () => calls.push("cancel"),
      }
    );

    expect(ui.getByRole("status").textContent).toContain("Approve binding this host to @rvale");
    expect(ui.getByRole("switch", { name: "Web App access" }).getAttribute("aria-checked")).toBe(
      "true"
    );
    fireEvent.click(ui.getByRole("button", { name: "Open Account Settings again" }));
    fireEvent.click(ui.getByRole("button", { name: "Cancel" }));

    expect(calls).toEqual(["open", "cancel"]);
  });
});

describe("approving a passkey recovery", () => {
  const recovery = (view: RecoveryView, typed: string, calls: Array<string> = []) => ({
    view,
    typed,
    onOpen: () => calls.push("open"),
    onType: (next: string) => calls.push(`type:${next}`),
    onCancel: () => calls.push("cancel"),
    onApprove: () => calls.push("approve"),
  });

  test("is offered only on a working binding this app has user access to", () => {
    const shown = (phase: Phase) => {
      const ui = row(phase, [], { recovery: recovery({ kind: "closed", approved: false }, "") });
      const found = ui.queryByRole("button", { name: "Approve a passkey recovery…" }) !== null;

      cleanup();

      return found;
    };

    expect(shown({ kind: "on", view: BOUND, userAccess: true })).toBe(true);
    expect(shown({ kind: "on", view: BOUND, userAccess: false })).toBe(false);
    expect(
      shown({
        kind: "on",
        view: { ...BOUND, bindingGone: true, connected: false },
        userAccess: true,
      })
    ).toBe(false);
    expect(shown({ kind: "off", chosen: CLOUD, failure: null })).toBe(false);
  });

  test("the form names the Account it approves for and what it removes; it submits only a whole code", () => {
    const calls: Array<string> = [];
    const phase: Phase = { kind: "on", view: BOUND, userAccess: true };

    const partial = row(phase, [], {
      recovery: recovery({ kind: "entering", ready: false, refusal: null }, "7F3A", calls),
    });

    const approve = partial.getByRole("button", { name: "Approve recovery for @rvale" });

    expect(approve.hasAttribute("disabled")).toBe(true);
    expect(partial.getByText(/Every other passkey of @rvale is removed/).textContent).toContain(
      "This can't be undone."
    );
    cleanup();

    const ready = row(phase, [], {
      recovery: recovery({ kind: "entering", ready: true, refusal: null }, "7F3A9C21E4", calls),
    });

    fireEvent.change(ready.getByRole("textbox", { name: "Recovery code" }), {
      target: { value: "7f3a9 c21e4" },
    });
    fireEvent.click(ready.getByRole("button", { name: "Approve recovery for @rvale" }));
    fireEvent.click(ready.getByRole("button", { name: "Cancel" }));

    expect(calls).toEqual(["type:7f3a9 c21e4", "approve", "cancel"]);
  });

  test("approving, refused and approved each say so", () => {
    const phase: Phase = { kind: "on", view: BOUND, userAccess: true };

    const busy = row(phase, [], { recovery: recovery({ kind: "approving" }, "7F3A9C21E4") });

    expect(busy.getByRole("button", { name: "Approving…" }).hasAttribute("disabled")).toBe(true);
    cleanup();

    const refused = row(phase, [], {
      recovery: recovery(
        { kind: "entering", ready: true, refusal: "Couldn't approve the recovery: Code spent." },
        "7F3A9C21E4"
      ),
    });

    expect(refused.getByRole("alert").textContent).toBe(
      "Couldn't approve the recovery: Code spent."
    );
    cleanup();

    const approved = row(phase, [], { recovery: recovery({ kind: "closed", approved: true }, "") });

    expect(approved.getByRole("status").textContent).toStartWith("Recovery approved for @rvale.");
  });
});
