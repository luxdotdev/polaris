import { describe, expect, test } from "bun:test";
import { emptyAccount, fullAccount } from "./fake.testing.ts";
import {
  Act,
  deviceRows,
  deviceSummaryOf,
  hostRows,
  passkeyRows,
  RowControls,
  rowControlsOf,
  signInRows,
} from "./rows.ts";
import { Step } from "./state.ts";

const now = new Date("2026-12-16T12:00:00Z");

const clock = { now, timeZone: "UTC" };

describe("devices", () => {
  const rows = deviceRows(fullAccount(now), clock);
  const byName = (name: string) => rows.find((row) => row.name === name)!;

  test("lists Desktop and Mobile Apps by sign-in, then Web App browsers, as the mockup does", () => {
    expect(rows.map((row) => `${row.name} · ${row.tag}`)).toEqual([
      "MacBook Pro · Desktop App",
      "Rowan's iPhone · Mobile App",
      "Safari, macOS · Web App · this browser",
      "Firefox, Linux · Web App",
    ]);
    expect(deviceSummaryOf(fullAccount(now))).toBe("Desktop App · Mobile App · 2 browsers");
  });

  test("revoking another browser warns of the 15-minute tail on hosts, in the mockup's words", () => {
    expect(byName("Firefox, Linux").confirm).toEqual({
      text: "Firefox, Linux can't sign in again. On your hosts it ends within 15 minutes; to cut it off now, unlink it from the Desktop App or Mobile App.",
      label: "Revoke Firefox, Linux",
    });
    expect(byName("Firefox, Linux").act).toEqual(Act.RevokeBrowser({ id: "br-firefox" }));
  });

  test("this browser signs out at once: its Web App key, then its own sign-in", () => {
    const here = byName("Safari, macOS");

    expect(here.button).toBe("Sign out");
    expect(here.confirm).toBeNull();
    expect(here.act).toEqual(Act.SignOutHere({ browserId: "br-safari", signInId: "si-safari" }));
  });

  test("an empty account lists no device and leaves the summary empty", () => {
    expect(deviceRows(emptyAccount(now), clock)).toEqual([]);
    expect(deviceSummaryOf(emptyAccount(now))).toBe("");
  });
});

test("removing the last passkey says every Web App browser is signed out", () => {
  const account = fullAccount(now);
  const one = { ...account, passkeys: account.passkeys.slice(0, 1) };

  expect(passkeyRows(one, clock)[0]?.confirm?.text).toContain(
    "Every browser signed in to the Web App is signed out"
  );
  expect(passkeyRows(account, clock)[1]?.confirm?.text).toBe(
    "YubiKey 5C can't sign in to this account again."
  );
  expect(passkeyRows(account, clock)[1]?.line).toBe("Added Dec 4 · never used");
});

test("hosts show their key's fingerprint and the daemon they last registered", () => {
  expect(
    hostRows(fullAccount(now), clock).map((row) => [row.name, row.fingerprint, row.line])
  ).toEqual([
    ["Mac Studio", "a3f9·0c71·77e2", "Bound Dec 14 · daemon 0.16.0"],
    ["build-box", "5be0·91d4·0a3c", "Bound Dec 14 · daemon 0.16.0"],
    ["Raspberry Pi 4", "e71c·4402·b8f5", "Bound Nov 30 · daemon 0.14.2"],
  ]);
});

test("sign-ins put this browser first", () => {
  const rows = signInRows(
    { ...fullAccount(now), signIns: [...fullAccount(now).signIns].reverse() },
    clock
  );

  expect(rows[0]).toMatchObject({ name: "Safari, macOS", current: true });
  expect(rows.find((row) => row.name === "MacBook Pro · Desktop App")?.line).toBe("GitHub · Oct 3");
});

describe("rowControlsOf, over every kind of row and step", () => {
  const confirmed = { button: "Revoke", confirm: { text: "Gone for good.", label: "Revoke it" } };
  const immediate = { button: "Sign out", confirm: null };
  const steps = [Step.Idle(), Step.Confirming(), Step.Working(), Step.Refused({ reason: "No." })];

  for (const row of [confirmed, immediate]) {
    for (const step of steps) {
      test(`${row.button} while ${step._tag}`, () => {
        const controls = rowControlsOf(row, step);
        const busy = Step.$is("Working")(step);

        // Only a working row is busy, and a busy row never offers its action again.
        expect(controls.busy).toBe(busy);

        // A refusal is always said, and never hidden behind the plain button.
        if (Step.$is("Refused")(step))
          expect(RowControls.$is("Confirm")(controls) && controls.refusal).toBe("No.");

        // A confirm in place shows only for a row that asks first, once asked.
        if (Step.$is("Confirming")(step))
          expect(RowControls.$is(row.confirm === null ? "Button" : "Confirm")(controls)).toBe(true);

        if (Step.$is("Idle")(step))
          expect(RowControls.$is("Button")(controls) && controls.label).toBe(row.button);
      });
    }
  }
});
