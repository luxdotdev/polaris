import { afterEach, describe, expect, test } from "bun:test";
import { ACTION_STATES } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import type { HarnessLogin } from "./login.ts";
import {
  clearShares,
  editedShare,
  runShare,
  ShareStatus,
  shareFormOf,
  shareInputOf,
  shareOf,
} from "./shareForm.ts";

afterEach(clearShares);

const KEY = "h-1/s-1";

const LOGINS: ReadonlyArray<HarnessLogin | null> = [
  null,
  { kind: "consumer", plan: "Max" },
  { kind: "business" },
  { kind: "unknown" },
];

const form = {
  named: true,
  role: "contributor",
  login: { kind: "business" },
  harness: "claude",
} as const;

const statusNow = () => shareFormOf(shareInputOf(form, shareOf(KEY))).status;

describe("the Share form (19-8)", () => {
  test("its button, warning and outcome are decided together", () => {
    forEveryCombination(
      {
        named: [false, true],
        role: ["contributor", "commenter"],
        login: LOGINS,
        harness: ["claude"],
        share: ACTION_STATES,
        invited: [null, "Invited @ada as a Contributor"],
        failure: [null, "No GitHub login @ada"],
      },
      (input) => {
        const { status, warning } = shareFormOf(input);
        const pending = input.share === "pending";
        const ready = "ready" in status && status.ready;

        expect(ShareStatus.$is("Sharing")(status)).toBe(pending);
        expect(ready).toBe(
          !pending && input.named && !(input.role === "contributor" && input.login === null)
        );
        expect(warning !== null).toBe(
          input.role === "contributor" && input.login !== null && input.login.kind !== "business"
        );
        expect(ShareStatus.$is("Invited")(status)).toBe(
          input.share === "done" && input.invited !== null
        );
        expect(ShareStatus.$is("Failed")(status)).toBe(
          input.share === "failed" && input.failure !== null
        );
      }
    );
  });

  test("a share that ends after the sheet closed is what the reopened sheet shows", async () => {
    const reply = Promise.withResolvers<string>();
    const sharing = runShare(KEY, () => reply.promise);

    // The sheet closes: nothing holds the form, and the share goes on.
    reply.resolve("Invited @ada as a Contributor");
    await sharing;

    expect(statusNow()).toEqual(
      ShareStatus.Invited({ line: "Invited @ada as a Contributor", ready: true })
    );
  });

  test("Sharing never shows an earlier attempt's line", async () => {
    await runShare(KEY, () => Promise.reject(new Error("No GitHub login @ada")));
    expect(ShareStatus.$is("Failed")(statusNow())).toBe(true);

    const reply = Promise.withResolvers<string>();
    const again = runShare(KEY, () => reply.promise);

    expect(statusNow()).toEqual(ShareStatus.Sharing());
    reply.resolve("Invited @ada as a Contributor");
    await again;
  });

  test("editing the login or role drops an outcome that was about another invite", async () => {
    await runShare(KEY, () => Promise.reject(new Error("No GitHub login @ada")));
    editedShare(KEY);

    expect(statusNow()).toEqual(ShareStatus.Editing({ ready: true }));
  });

  test("Share pressed twice in one round sends one invite", async () => {
    let invites = 0;

    const share = () =>
      runShare(KEY, async () => {
        invites += 1;

        return "Invited @ada as a Contributor";
      });

    await Promise.all([share(), share()]);

    expect(invites).toBe(1);
  });
});
