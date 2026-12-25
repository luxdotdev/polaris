import { describe, expect, test } from "bun:test";
import type {
  SharedSessionView,
  ShareLogView,
  ShareView,
} from "../../../../shared/sharingContract.ts";
import {
  inviteFrom,
  expiresAtFor,
  initialsOf,
  logLine,
  ownerGroups,
  shareLine,
  shareLog,
  shareRefusal,
  shareTerm,
} from "./copy.ts";

const NOW = Date.parse("2026-11-16T15:00:00.000Z");

const DAY = 24 * 60 * 60 * 1000;

const alex = { login: "arivera", name: "Alex Rivera", avatar: null };

const share = (patch: Partial<ShareView>): ShareView => ({
  id: "sh1",
  person: alex,
  role: "commenter",
  createdAt: new Date(NOW - DAY).toISOString(),
  expiresAt: new Date(NOW + 6 * DAY).toISOString(),
  revokedAt: null,
  live: true,
  log: [],
  ...patch,
});

describe("sharing copy", () => {
  test("an Invite names its sender in full, or by handle without a name", () => {
    const from = (name: string | null) => inviteFrom({ login: "octocat", name, avatar: null });

    expect([from("The Octocat"), from("Lucas"), from(null), from("  ")]).toEqual([
      "The Octocat",
      "Lucas",
      "@octocat",
      "@octocat",
    ]);
  });

  test("a login not on the Account Server is named, with the server", () => {
    expect(shareRefusal({ code: "PersonNotFound", message: "" }, "@arikow", "Polaris Cloud")).toBe(
      "@arikow hasn't signed in to Polaris on Polaris Cloud, so they can't be invited from this account yet."
    );
    expect(shareRefusal({ code: "Unsupported", message: "" }, "arikow", "x")).toBe(
      "Couldn't share with @arikow."
    );
  });

  test("a Share reads as invited until accepted, then by its expiry, then how it ended", () => {
    expect(shareLine(share({}), NOW)).toStartWith("Invited as commenter · not accepted yet");

    const accepted = share({ log: [{ kind: "accepted", at: "", actor: null, detail: null }] });

    expect(shareLine(accepted, NOW)).toBe("Commenter · expires in 6 days");
    expect(shareLine({ ...accepted, revokedAt: new Date(NOW).toISOString() }, NOW)).toStartWith(
      "Commenter · revoked"
    );
  });

  test("beside its role control, a Share's line leaves the role out and still says it waits", () => {
    expect(shareTerm(share({}), NOW)).toBe("Invited · lapses Nov 22");
    expect(
      shareTerm(share({ log: [{ kind: "accepted", at: "", actor: null, detail: null }] }), NOW)
    ).toBe("Expires in 6 days");
  });

  test("the default expiry sends null, so the Host's default applies", () => {
    expect(expiresAtFor(7, NOW)).toBeNull();
    expect(expiresAtFor(30, NOW)).toBe(new Date(NOW + 30 * DAY).toISOString());
  });

  test("the share log merges every Share's entries, newest first", () => {
    const rows = shareLog([
      share({
        log: [
          { kind: "invited", at: "2026-11-16T14:20:00.000Z", actor: "You", detail: "commenter" },
          { kind: "accepted", at: "2026-11-16T14:22:00.000Z", actor: null, detail: null },
        ],
      }),
      share({
        id: "sh2",
        person: { login: "jlee", name: "Jordan Lee", avatar: null },
        log: [
          { kind: "granted", at: "2026-11-09T09:00:00.000Z", actor: "You", detail: "commenter" },
          { kind: "revoked", at: "2026-11-10T09:00:00.000Z", actor: "You", detail: null },
        ],
      }),
    ]);

    expect(rows.map((r) => r.line)).toEqual([
      "Alex Rivera joined",
      "You invited Alex Rivera as commenter",
      "You revoked Jordan Lee",
      "You made Jordan Lee a commenter",
    ]);
  });

  test("a refused device says why; a name another person chose stays inside its own line", () => {
    const line = (kind: ShareLogView["kind"], detail: string | null) =>
      logLine({ kind, at: "", actor: null, detail }, "Maya Chen");

    expect(
      ["person", "device", "signature", "malformed", "expired"].map((r) =>
        line("device-refused", r)
      )
    ).toEqual([
      "Polaris refused a device for Maya Chen: it belongs to someone else",
      "Polaris refused a device for Maya Chen: its sign-in is for another device",
      "Polaris refused a device for Maya Chen: its sign-in couldn't be verified",
      "Polaris refused a device for Maya Chen: its sign-in couldn't be read",
      "Polaris refused a device for Maya Chen: its sign-in had expired",
    ]);
    // A reason a newer Host gives still reads as a refusal.
    expect(line("device-refused", "quarantined")).toBe("Polaris refused a device for Maya Chen");
    expect(line("device-added", "MacBook Air")).toBe("New device for Maya Chen: MacBook Air");
    expect(line("device-added", null)).toBe("New device for Maya Chen");
  });

  test("initials come from the name, else the login", () => {
    expect(initialsOf(alex)).toBe("AR");
    expect(initialsOf({ login: "octo-cat", name: null, avatar: null })).toBe("OC");
  });

  test("shared sessions group by owner; the Account shows only with more than one", () => {
    const session = (sessionId: string, owner: string, accountId = "a1"): SharedSessionView => ({
      accountId,
      hostKey: `shared:${owner}`,
      sessionId,
      title: sessionId,
      owner: { login: owner, name: null, avatar: null },
      hostName: "Vega Studio",
      role: "commenter",
      selfPersonId: "p-maya",
      hostOffline: false,
      ended: false,
    });

    const sessions = [session("s1", "lucas"), session("s2", "priya"), session("s3", "lucas")];
    const one = ownerGroups(sessions, [{ id: "a1", login: "maya" }]);

    expect(one.map((g) => [g.owner.login, g.sessions.length, g.via])).toEqual([
      ["lucas", 2, null],
      ["priya", 1, null],
    ]);

    const two = ownerGroups(sessions, [
      { id: "a1", login: "maya" },
      { id: "a2", login: "maya-work" },
    ]);

    expect(two[0]?.via).toBe("@maya");
  });
});
