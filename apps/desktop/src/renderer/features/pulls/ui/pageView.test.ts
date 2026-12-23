import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { accountFilterOf, captionShown, PullPage, pullPageOf } from "./pageView.ts";

const TWO = [
  { id: 1, login: "ada-dev" },
  { id: 2, login: "ada-work" },
];

const DOMAINS = {
  github: ["loading", "no-keychain", "signed-out", "unreachable", "ok"],
  total: [0, 3],
  // 9: an account no longer offered (signed out since it was picked).
  accountId: [null, 2, 9],
  offered: ["none", "two"],
} as const;

const pageFor = (input: {
  readonly github: (typeof DOMAINS.github)[number];
  readonly total: number;
  readonly accountId: number | null;
  readonly offered: "none" | "two";
}) => {
  const offered = input.offered === "two" ? TWO : [];
  const filter = accountFilterOf(input.accountId, offered);

  return {
    filter,
    page: pullPageOf({ github: input.github, total: input.total, filter, offered }),
  };
};

test("a picked account filters exactly while its segment is offered", () => {
  forEveryCombination(DOMAINS, (input) => {
    const { filter } = pageFor(input);
    const offered = input.offered === "two" && input.accountId === 2;

    expect(filter).toBe(offered ? input.accountId : null);
  });
});

test("rows render exactly when there are rows, and a pane stands in exactly when there are none", () => {
  forEveryCombination(DOMAINS, (input) => {
    const { page } = pageFor(input);

    expect(PullPage.$is("Rows")(page)).toBe(input.total > 0);
  });
});

test("the signed-out and no-keychain pane shows exactly when nothing is listed in that state", () => {
  forEveryCombination(DOMAINS, (input) => {
    const { page } = pageFor(input);

    expect(PullPage.$is("SignedOut")(page)).toBe(
      input.total === 0 && input.github === "signed-out"
    );
    expect(PullPage.$is("NoKeychain")(page)).toBe(
      input.total === 0 && input.github === "no-keychain"
    );
  });
});

test("'nothing open for an account' shows exactly when GitHub answered and an offered pick has no rows", () => {
  forEveryCombination(DOMAINS, (input) => {
    const { page, filter } = pageFor(input);
    const expected = input.total === 0 && input.github === "ok" && filter !== null;

    expect(PullPage.$is("NoneForAccount")(page)).toBe(expected);

    if (PullPage.$is("NoneForAccount")(page)) expect(page.login).toBe("ada-work");

    // "No open pull requests" across every account never shows under a filter in force.
    if (PullPage.$is("NoneOpen")(page)) expect(filter).toBeNull();
  });
});

test("the sign-in notice sits over rows exactly when nobody is signed in", () => {
  forEveryCombination(DOMAINS, (input) => {
    const { page } = pageFor(input);
    const notice = PullPage.$is("Rows")(page) ? page.accountNotice : null;

    const missing =
      input.github === "signed-out" || input.github === "no-keychain" ? input.github : null;

    expect(notice).toBe(input.total > 0 ? missing : null);
  });
});

test("the header's caption shows exactly while GitHub is asked or has answered", () => {
  forEveryCombination(DOMAINS, (input) => {
    const { page } = pageFor(input);

    expect(captionShown(page)).toBe(input.github === "loading" || input.github === "ok");
  });
});

test("loading, unreachable and 'nothing open' each show exactly in their own empty state", () => {
  forEveryCombination(DOMAINS, (input) => {
    const { page, filter } = pageFor(input);
    const empty = input.total === 0;

    expect(PullPage.$is("Loading")(page)).toBe(empty && input.github === "loading");
    expect(PullPage.$is("Unreachable")(page)).toBe(empty && input.github === "unreachable");
    expect(PullPage.$is("NoneOpen")(page)).toBe(empty && input.github === "ok" && filter === null);
  });
});
