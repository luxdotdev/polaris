import { expect, test } from "bun:test";
import { SUMMARY } from "../testing/hosts.ts";
import { hostsStructured, hostsText } from "./hostsText.ts";
import { finding } from "./result.ts";

const now = Date.parse("2026-12-05T12:00:00Z");

const views = [
  { name: "studio", lastSeenAt: null, answer: { ok: true, value: SUMMARY } as const },
  {
    name: "work",
    lastSeenAt: new Date(now - 60_000),
    answer: {
      ok: false,
      finding: finding(
        "E-NOT-ADMITTED",
        "work does not accept this account for remote agents (person)",
        "The user turns remote agents on."
      ),
    } as const,
  },
  {
    name: "rpi",
    lastSeenAt: new Date(now - 2 * 3600_000),
    answer: {
      ok: false,
      finding: finding("E-HOST-OFFLINE", "rpi is offline", "Wake it."),
    } as const,
  },
];

test("hosts shows each host online, refusing or offline, and ends in Next", () => {
  const text = hostsText(views, now);

  expect(text).toStartWith("3 hosts allow remote agents.");
  expect(text).toContain(
    "studio · online · Polaris 0.9.2\n  Workspaces: polaris, site\n  Harnesses: claude (default; opus, sonnet)\n  Your sessions:"
  );
  expect(text).toContain(
    "work · online · not available: work does not accept this account for remote agents (person)"
  );
  expect(text).toContain(
    "rpi · offline · last online 2 h ago\n  Ask the user to turn it on, or start Polaris there, to use it."
  );
  expect(text.split("\n").at(-1)).toStartWith("Next: delegate {host, workspace, prompt}");
});

test("a host that refused the token was reached, so it counts as online", () => {
  expect(hostsStructured(views).hosts.map((h) => h.online)).toEqual([true, true, false]);
});
