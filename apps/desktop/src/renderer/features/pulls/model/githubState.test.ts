import { describe, expect, test } from "bun:test";
import { type AccountsFacts, EMPTY_LIST, githubStateOf } from "./githubState.ts";

const accounts = (signedIn: boolean, storageAvailable = true): AccountsFacts => ({
  accounts: signedIn ? [{ state: "ok" }] : [],
  storageAvailable,
});

describe("GitHub's state on Review's list", () => {
  test("nobody signed in, with and without a keychain", () => {
    expect(githubStateOf(accounts(false), null)).toBe("signed-out");
    expect(githubStateOf(accounts(false, false), null)).toBe("no-keychain");

    // An account whose sign-in ended stays listed.
    const ended: AccountsFacts = { accounts: [{ state: "signed-out" }], storageAvailable: true };

    expect(githubStateOf(ended, null)).toBe("signed-out");
  });

  test("a first poll that failed is unreachable, not loading forever", () => {
    expect(githubStateOf(accounts(true), { ...EMPTY_LIST, error: "fetch failed" })).toBe(
      "unreachable"
    );
    expect(githubStateOf(accounts(true), EMPTY_LIST)).toBe("loading");
    expect(githubStateOf(accounts(true), { ...EMPTY_LIST, updatedAt: 1 })).toBe("ok");
  });
});
