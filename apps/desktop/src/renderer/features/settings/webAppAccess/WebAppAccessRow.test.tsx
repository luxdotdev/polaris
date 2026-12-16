import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@polaris/ui";
import { afterEach, describe, expect, test } from "bun:test";
import type { PolarisAccountView } from "../../../../shared/accountsContract.ts";
import type { Phase } from "./model.ts";
import { WebAppAccessRow } from "./WebAppAccessRow.tsx";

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

const row = (phase: Phase, chosen: Array<string>) =>
  render(
    <TooltipProvider>
      <WebAppAccessRow
        hostLabel="Mac Studio"
        phase={phase}
        accounts={[CLOUD, WORK]}
        needsPasskey={[WORK.id]}
        busy={false}
        onSwitch={() => undefined}
        onChoose={(id) => chosen.push(id)}
        onAddAccount={() => undefined}
        onAccountSettings={null}
        onRetry={() => undefined}
      />
    </TooltipProvider>
  );

afterEach(cleanup);

describe("the bind menu", () => {
  test("opens on every signed-in Account, says which needs a passkey, and binds the one picked", () => {
    const chosen: Array<string> = [];

    row({ kind: "off", chosen: null, failure: null }, chosen);

    act(() => {
      fireEvent.keyDown(screen.getByRole("combobox", { name: "Polaris account" }), {
        key: "ArrowDown",
      });
    });

    expect(screen.getByText("Bind Mac Studio to")).not.toBeNull();
    expect(screen.getByText("accounts.example.dev · needs a passkey first")).not.toBeNull();

    act(() => {
      fireEvent.keyDown(screen.getByRole("option", { name: /@rvale\b.*Polaris Cloud/ }), {
        key: "Enter",
      });
    });

    expect(chosen).toEqual([CLOUD.id]);
  });

  test("stays shut while on: another Account means turning it off first", () => {
    row(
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
      },
      []
    );

    const menu = screen.getByRole("combobox", { name: "Polaris account" });

    expect(menu.textContent).toBe("@rvale · Polaris Cloud");
    expect(menu.hasAttribute("disabled")).toBe(true);
  });
});
